import io
from datetime import timedelta
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.token_blacklist.models import (
    BlacklistedToken,
    OutstandingToken,
)
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from drive.models import Folder, PendingStorageCleanup
from users.models import ActionToken
from users.services.email_service import EmailService
from users.throttles import EmailChangeThrottle, LoginThrottle, RegisterThrottle
from users.utils.action_tokens import generate_action_token

User = get_user_model()


def _make_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), color=(30, 120, 220)).save(buf, format="PNG")
    return buf.getvalue()


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    JWT_COOKIE_SECURE=False,
    CSRF_COOKIE_SECURE=False,
)
class UsersAuthAndSecurityTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.csrf_client = APIClient(enforce_csrf_checks=True)
        self.user = User.objects.create_user(
            username="alice",
            email="alice@example.com",
            first_name="Alice",
            last_name="Smith",
            password="StrongPassword123!",
            is_verified=True,
        )

    def _get_csrf(self, client: APIClient) -> str:
        res = client.get("/api/auth/csrf/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return res.cookies["csrftoken"].value

    @patch("users.tasks.send_action_token_email_task.delay")
    def test_register_creates_user_root_folder_and_enforces_ci_uniqueness(
        self, _mock_email_delay
    ):
        csrf_token = self._get_csrf(self.csrf_client)

        # Missing CSRF rejected
        no_csrf = self.csrf_client.post(
            "/api/auth/register/",
            {
                "username": "charlie",
                "email": "Charlie@Example.com",
                "first_name": "Charlie",
                "last_name": "Brown",
                "password": "ComplexPassword#2026!",
            },
            format="json",
        )
        self.assertEqual(no_csrf.status_code, status.HTTP_403_FORBIDDEN)

        # Valid registration
        with self.captureOnCommitCallbacks(execute=True):
            res = self.csrf_client.post(
                "/api/auth/register/",
                {
                    "username": "charlie",
                    "email": "  Charlie@Example.COM ",
                    "first_name": "Charlie",
                    "last_name": "Brown",
                    "password": "ComplexPassword#2026!",
                },
                format="json",
                HTTP_X_CSRFTOKEN=csrf_token,
            )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        created = User.objects.get(username="charlie")
        self.assertEqual(created.email, "charlie@example.com")
        self.assertFalse(created.is_verified)
        self.assertTrue(Folder.objects.filter(owner=created, is_root=True).exists())
        self.assertTrue(
            ActionToken.objects.filter(
                user=created, purpose=ActionToken.Purpose.EMAIL_VERIFICATION
            ).exists()
        )
        _mock_email_delay.assert_called_once()

        # Case-insensitive duplicate email -> 400 (never 500)
        dup_email = self.client.post(
            "/api/auth/register/",
            {
                "username": "charlie2",
                "email": "CHARLIE@EXAMPLE.COM",
                "first_name": "C",
                "last_name": "B",
                "password": "ComplexPassword#2026!",
            },
            format="json",
        )
        self.assertEqual(dup_email.status_code, status.HTTP_400_BAD_REQUEST)

        # Case-insensitive duplicate username -> 400
        dup_user = self.client.post(
            "/api/auth/register/",
            {
                "username": "ChArLiE",
                "email": "charlie2@example.com",
                "first_name": "C",
                "last_name": "B",
                "password": "ComplexPassword#2026!",
            },
            format="json",
        )
        self.assertEqual(dup_user.status_code, status.HTTP_400_BAD_REQUEST)

        # Password similar to username/email rejected
        weak_pw = self.client.post(
            "/api/auth/register/",
            {
                "username": "david123",
                "email": "david123@example.com",
                "first_name": "David",
                "last_name": "Tester",
                "password": "david123@example.com",
            },
            format="json",
        )
        self.assertEqual(weak_pw.status_code, status.HTTP_400_BAD_REQUEST)

    def test_register_throttle(self):
        cache.clear()
        with patch.dict(RegisterThrottle.THROTTLE_RATES, {"auth_register": "1/hour"}):
            self.client.post(
                "/api/auth/register/",
                {
                    "username": "tuser1",
                    "email": "tuser1@example.com",
                    "first_name": "T",
                    "last_name": "One",
                    "password": "ComplexPassword#2026!",
                },
                format="json",
            )
            res2 = self.client.post(
                "/api/auth/register/",
                {
                    "username": "tuser2",
                    "email": "tuser2@example.com",
                    "first_name": "T",
                    "last_name": "Two",
                    "password": "ComplexPassword#2026!",
                },
                format="json",
            )
            self.assertEqual(res2.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_login_ci_email_remember_cookie_and_throttle(self):
        # Case-insensitive email login with remember=False -> session cookie
        res = self.client.post(
            "/api/auth/login/",
            {
                "email": "  ALICE@Example.com ",
                "password": "StrongPassword123!",
                "remember": False,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn("access", res.data)
        cookie = res.cookies[settings.JWT_COOKIE_REFRESH]
        self.assertTrue(cookie["httponly"])
        self.assertEqual(cookie["max-age"], "")

        # remember=True -> persistent cookie
        res_persist = self.client.post(
            "/api/auth/login/",
            {
                "email": "alice@example.com",
                "password": "StrongPassword123!",
                "remember": True,
            },
            format="json",
        )
        self.assertEqual(res_persist.status_code, status.HTTP_200_OK)
        self.assertTrue(int(res_persist.cookies[settings.JWT_COOKIE_REFRESH]["max-age"]) > 0)

        # Invalid creds -> 401
        bad = self.client.post(
            "/api/auth/login/",
            {"email": "alice@example.com", "password": "wrong"},
            format="json",
        )
        self.assertEqual(bad.status_code, status.HTTP_401_UNAUTHORIZED)

        # Throttle login brute-force
        cache.clear()
        with patch.dict(LoginThrottle.THROTTLE_RATES, {"auth_login": "2/min"}):
            self.client.post(
                "/api/auth/login/",
                {"email": "alice@example.com", "password": "wrong"},
                format="json",
            )
            self.client.post(
                "/api/auth/login/",
                {"email": "alice@example.com", "password": "wrong"},
                format="json",
            )
            res_throttled = self.client.post(
                "/api/auth/login/",
                {"email": "alice@example.com", "password": "wrong"},
                format="json",
            )
            self.assertEqual(res_throttled.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_refresh_rotation_blacklisting_and_logout_with_expired_access(self):
        login_res = self.client.post(
            "/api/auth/login/",
            {"email": "alice@example.com", "password": "StrongPassword123!"},
            format="json",
        )
        old_refresh = login_res.cookies[settings.JWT_COOKIE_REFRESH].value

        # Rotate refresh token
        self.client.cookies[settings.JWT_COOKIE_REFRESH] = old_refresh
        ref_res = self.client.post("/api/auth/refresh/")
        self.assertEqual(ref_res.status_code, status.HTTP_200_OK)
        new_refresh = ref_res.cookies[settings.JWT_COOKIE_REFRESH].value
        self.assertNotEqual(old_refresh, new_refresh)

        # Replaying old refresh token returns 401 and clears cookie
        self.client.cookies[settings.JWT_COOKIE_REFRESH] = old_refresh
        replay = self.client.post("/api/auth/refresh/")
        self.assertEqual(replay.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(replay.cookies[settings.JWT_COOKIE_REFRESH].value, "")

        # Logout succeeds even with an expired/invalid Bearer access token
        expired = AccessToken.for_user(self.user)
        expired.set_exp(lifetime=timedelta(seconds=-10))
        self.client.cookies[settings.JWT_COOKIE_REFRESH] = new_refresh
        logout_res = self.client.post(
            "/api/auth/logout/",
            HTTP_AUTHORIZATION=f"Bearer {str(expired)}",
        )
        self.assertEqual(logout_res.status_code, status.HTTP_200_OK)
        self.assertEqual(logout_res.cookies[settings.JWT_COOKIE_REFRESH].value, "")

        # Blacklisted token can no longer refresh
        self.client.cookies[settings.JWT_COOKIE_REFRESH] = new_refresh
        after_logout = self.client.post("/api/auth/refresh/")
        self.assertEqual(after_logout.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_profile_patch_cannot_change_email_and_put_disallowed(self):
        other = User.objects.create_user(
            username="BobUser",
            email="bob@example.com",
            first_name="Bob",
            last_name="Jones",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.assertIsNotNone(other)
        self.client.force_authenticate(user=self.user)

        # PUT is disallowed
        put_res = self.client.put("/api/auth/me/", {"username": "alice2"}, format="json")
        self.assertEqual(put_res.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

        # PATCH attempting to overwrite email leaves email unchanged
        patch_res = self.client.patch(
            "/api/auth/me/",
            {
                "username": "alice_updated",
                "email": "hijacked@example.com",
                "first_name": "Alice",
                "last_name": "Updated",
            },
            format="json",
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "alice@example.com")
        self.assertEqual(self.user.username, "alice_updated")

        # Case-insensitive username collision -> 400
        dup_username = self.client.patch(
            "/api/auth/me/",
            {"username": "bobuser"},
            format="json",
        )
        self.assertEqual(dup_username.status_code, status.HTTP_400_BAD_REQUEST)

    @patch("drive.tasks.dispatch_pending_cleanups")
    @patch("users.views.upload_fileobj", return_value={"key": "users/1/profile-pictures/x.png"})
    def test_profile_picture_validation_durable_cleanup_and_uniform_404(
        self, _mock_upload, mock_dispatch
    ):
        self.client.force_authenticate(user=self.user)
        self.user.profile_picture_key = "users/1/profile-pictures/old.png"
        self.user.save(update_fields=["profile_picture_key"])

        # Spoofed non-image rejected
        fake_img = SimpleUploadedFile(
            "evil.png",
            b"<script>alert(1)</script>",
            content_type="image/png",
        )
        bad_res = self.client.patch(
            "/api/auth/profile-picture/",
            {"profile_picture": fake_img},
            format="multipart",
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Real PNG succeeds and enqueues durable cleanup for old_key
        valid_img = SimpleUploadedFile(
            "avatar.png",
            _make_png_bytes(),
            content_type="image/png",
        )
        ok_res = self.client.patch(
            "/api/auth/profile-picture/",
            {"profile_picture": valid_img},
            format="multipart",
        )
        self.assertEqual(ok_res.status_code, status.HTTP_200_OK)
        self.assertTrue(
            PendingStorageCleanup.objects.filter(
                object_key="users/1/profile-pictures/old.png",
                status=PendingStorageCleanup.Status.PENDING,
            ).exists()
        )
        mock_dispatch.assert_called()

        # Uniform 404 between nonexistent user and user without profile picture
        anon = APIClient()
        no_pic_user = User.objects.create_user(
            username="nopic",
            email="nopic@example.com",
            first_name="No",
            last_name="Pic",
            password="StrongPassword123!",
        )
        r_missing = anon.get("/api/auth/profile-picture/99999999/")
        r_nopic = anon.get(f"/api/auth/profile-picture/{no_pic_user.pk}/")
        self.assertEqual(r_missing.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(r_nopic.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(r_missing.data["detail"], r_nopic.data["detail"])

    @patch("users.tasks.send_action_token_email_task.delay")
    def test_email_change_request_confirm_throttle_and_cooldown(
        self, mock_email_delay
    ):
        """Regression test for EmailChangeRequestView validated_data['email'] bug."""
        existing = User.objects.create_user(
            username="taken",
            email="taken@example.com",
            first_name="Taken",
            last_name="User",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.assertIsNotNone(existing)
        self.client.force_authenticate(user=self.user)

        # Case-insensitive duplicate rejected
        dup = self.client.post(
            "/api/auth/email-change/",
            {"email": "TAKEN@EXAMPLE.COM"},
            format="json",
        )
        self.assertEqual(dup.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid email change request succeeds (previously crashed with KeyError: 'new_email')
        with self.captureOnCommitCallbacks(execute=True):
            req = self.client.post(
                "/api/auth/email-change/",
                {"email": "  NewAlice@Example.COM "},
                format="json",
            )
        self.assertEqual(req.status_code, status.HTTP_200_OK)
        mock_email_delay.assert_called_once()
        raw_token = mock_email_delay.call_args.kwargs["raw_token"]
        self.assertEqual(
            mock_email_delay.call_args.kwargs["target_email"],
            "newalice@example.com",
        )

        # Confirm email change updates email & sets cooldown
        confirm = APIClient().post(
            "/api/auth/email-change/confirm/",
            {"token": raw_token},
            format="json",
        )
        self.assertEqual(confirm.status_code, status.HTTP_200_OK)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "newalice@example.com")
        self.assertIsNotNone(self.user.last_email_change_at)

        # Token cannot be reused
        reuse = APIClient().post(
            "/api/auth/email-change/confirm/",
            {"token": raw_token},
            format="json",
        )
        self.assertEqual(reuse.status_code, status.HTTP_400_BAD_REQUEST)

        # 90-day cooldown returns 429 with allowed_at
        cooldown_res = self.client.post(
            "/api/auth/email-change/",
            {"email": "another@example.com"},
            format="json",
        )
        self.assertEqual(cooldown_res.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertIn("allowed_at", cooldown_res.data)

        # EmailChangeThrottle is UserRateThrottle (per authenticated user)
        self.user.last_email_change_at = timezone.now() - timedelta(days=91)
        self.user.save(update_fields=["last_email_change_at"])
        cache.clear()
        with patch.dict(EmailChangeThrottle.THROTTLE_RATES, {"email_change": "1/day"}):
            first = self.client.post(
                "/api/auth/email-change/",
                {"email": "once@example.com"},
                format="json",
            )
            self.assertEqual(first.status_code, status.HTTP_200_OK)
            second = self.client.post(
                "/api/auth/email-change/",
                {"email": "twice@example.com"},
                format="json",
            )
            self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @patch("users.tasks.send_action_token_email_task.delay")
    def test_password_reset_blacklists_all_tokens_and_prints_no_secrets(
        self, mock_email_delay
    ):
        # Create two outstanding refresh tokens
        RefreshToken.for_user(self.user)
        RefreshToken.for_user(self.user)
        self.assertEqual(OutstandingToken.objects.filter(user=self.user).count(), 2)

        # Verify EmailService.send_password_reset_email does not print raw token
        with patch("builtins.print") as mock_print:
            EmailService.send_password_reset_email(
                user=self.user,
                raw_token="SUPER_SECRET_RESET_TOKEN",
                target_email=self.user.email,
            )
            mock_print.assert_not_called()

        # Request reset (case-insensitive email)
        with self.captureOnCommitCallbacks(execute=True):
            req = self.client.post(
                "/api/auth/password-reset/",
                {"email": "ALICE@EXAMPLE.COM"},
                format="json",
            )
        self.assertEqual(req.status_code, status.HTTP_200_OK)
        raw_token = mock_email_delay.call_args.kwargs["raw_token"]

        # Non-existent email returns identical generic message (no enumeration)
        req_missing = self.client.post(
            "/api/auth/password-reset/",
            {"email": "nobody@example.com"},
            format="json",
        )
        self.assertEqual(req_missing.status_code, status.HTTP_200_OK)
        self.assertEqual(req.data["detail"], req_missing.data["detail"])

        # Confirm reset updates password & blacklists all outstanding JWTs
        confirm = self.client.post(
            "/api/auth/password-reset/confirm/",
            {"token": raw_token, "new_password": "EvenStrongerPassword#99!"},
            format="json",
        )
        self.assertEqual(confirm.status_code, status.HTTP_200_OK)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("EvenStrongerPassword#99!"))
        self.assertEqual(
            BlacklistedToken.objects.filter(token__user=self.user).count(), 2
        )

    def test_verify_email_and_resend_verification(self):
        unverified = User.objects.create_user(
            username="unver",
            email="unver@example.com",
            first_name="Un",
            last_name="Ver",
            password="StrongPassword123!",
            is_verified=False,
        )
        raw_tok, tok_hash = generate_action_token()
        ActionToken.objects.create(
            user=unverified,
            purpose=ActionToken.Purpose.EMAIL_VERIFICATION,
            token_hash=tok_hash,
            target_email=unverified.email,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        res = self.client.post(
            "/api/auth/verify-email/", {"token": raw_tok}, format="json"
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        unverified.refresh_from_db()
        self.assertTrue(unverified.is_verified)

        # Replay fails
        replay = self.client.post(
            "/api/auth/verify-email/", {"token": raw_tok}, format="json"
        )
        self.assertEqual(replay.status_code, status.HTTP_400_BAD_REQUEST)

    def test_health_and_readiness_endpoints(self):
        anon = APIClient()
        h = anon.get("/api/health/")
        self.assertEqual(h.status_code, status.HTTP_200_OK)
        self.assertEqual(h.json()["status"], "ok")

        r = anon.get("/api/ready/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["status"], "ready")
        self.assertEqual(r.json()["checks"]["database"], "ok")
        self.assertEqual(r.json()["checks"]["redis"], "ok")

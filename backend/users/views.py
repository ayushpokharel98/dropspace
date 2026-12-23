import logging
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError
from django.http import HttpResponseRedirect, JsonResponse
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from humanize import precisedelta
from rest_framework import generics, status
from rest_framework.exceptions import (
    AuthenticationFailed,
    NotFound,
    Throttled,
    ValidationError,
)
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.serializers import (
    TokenObtainPairSerializer,
    TokenRefreshSerializer,
)
from rest_framework_simplejwt.tokens import RefreshToken

from api.storage import (
    StorageError,
    generate_download_url,
    generate_object_key,
    upload_fileobj,
)
from users.models import ActionToken
from users.serializers import (
    EmailChangeConfirmSerializer,
    EmailChangeRequestSerializer,
    PasswordRequestConfirmSerializer,
    PasswordResetRequestSerializer,
    ProfilePictureUploadSerializer,
    ResendVerificationSerializer,
    UserProfileUpdateSerializer,
    UserRegisterSerializer,
    UserSerializer,
    VerifyEmailSerializer,
)
from users.services.action_token_service import ActionTokenService
from users.throttles import (
    ActionTokenConfirmThrottle,
    EmailChangeThrottle,
    LoginThrottle,
    PasswordResetThrottle,
    ProfilePictureThrottle,
    RefreshThrottle,
    RegisterThrottle,
    ResendVerificationThrottle,
)

logger = logging.getLogger(__name__)

User = get_user_model()

REFRESH_COOKIE_PATH = "/api/auth/"
EMAIL_CHANGE_COOLDOWN = timedelta(days=90)


def _refresh_cookie_max_age() -> int:
    lifetime = settings.SIMPLE_JWT.get("REFRESH_TOKEN_LIFETIME", timedelta(days=7))
    return int(lifetime.total_seconds())


def set_refresh_cookie(response, token, *, persistent: bool = True):
    response.set_cookie(
        key=settings.JWT_COOKIE_REFRESH,
        value=token,
        max_age=_refresh_cookie_max_age() if persistent else None,
        httponly=settings.JWT_COOKIE_HTTP_ONLY,
        secure=settings.JWT_COOKIE_SECURE,
        samesite=settings.JWT_COOKIE_SAMESITE,
        path=REFRESH_COOKIE_PATH,
    )


def clear_refresh_cookie(response):
    response.delete_cookie(
        key=settings.JWT_COOKIE_REFRESH,
        path=REFRESH_COOKIE_PATH,
        samesite=settings.JWT_COOKIE_SAMESITE,
    )


@ensure_csrf_cookie
def csrf_view(request):
    return JsonResponse({"detail": "CSRF cookie set."})


class UserDetailView(generics.RetrieveUpdateAPIView):
    serializer_class = UserSerializer
    permission_classes = [IsAuthenticated]
    http_method_names = ["get", "patch", "head", "options"]

    def get_serializer_class(self):
        if self.request.method == "PATCH":
            return UserProfileUpdateSerializer
        return UserSerializer

    def get_object(self):
        return self.request.user


class RegisterView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [RegisterThrottle]

    @method_decorator(csrf_protect)
    def post(self, request):
        serializer = UserRegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = serializer.save()
        except IntegrityError as exc:
            raise ValidationError(
                {"detail": "An account with this email or username already exists."}
            ) from exc

        return Response(
            UserSerializer(user, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )


class LoginView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [LoginThrottle]

    @method_decorator(csrf_protect)
    def post(self, request):
        data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data)
        if isinstance(data.get("email"), str):
            data["email"] = data["email"].strip().lower()
        remember = data.get("remember", True)
        if isinstance(remember, str):
            remember = remember.strip().lower() in {"1", "true", "yes", "on"}
        else:
            remember = bool(remember)

        serializer = TokenObtainPairSerializer(data=data)
        try:
            serializer.is_valid(raise_exception=True)
        except AuthenticationFailed:
            return Response(
                {"detail": "No active account found with the given credentials."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        tokens = serializer.validated_data
        response = Response({"access": tokens["access"]})
        set_refresh_cookie(response, tokens["refresh"], persistent=remember)
        return response


class RefreshView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [RefreshThrottle]

    @method_decorator(csrf_protect)
    def post(self, request):
        refresh_token = request.COOKIES.get(settings.JWT_COOKIE_REFRESH)
        if not refresh_token:
            return Response(
                {"detail": "Refresh token missing."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        serializer = TokenRefreshSerializer(data={"refresh": refresh_token})
        try:
            serializer.is_valid(raise_exception=True)
        except (TokenError, InvalidToken):
            response = Response(
                {"detail": "Refresh token is invalid or expired."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
            clear_refresh_cookie(response)
            return response

        tokens = serializer.validated_data
        response = Response({"access": tokens["access"]})
        new_refresh_token = tokens.get("refresh")
        if new_refresh_token:
            set_refresh_cookie(response, new_refresh_token, persistent=True)
        return response


class LogoutView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    @method_decorator(csrf_protect)
    def post(self, request):
        refresh_token = request.COOKIES.get(settings.JWT_COOKIE_REFRESH)
        if refresh_token:
            try:
                token = RefreshToken(refresh_token)
                token.blacklist()
            except TokenError:
                pass

        response = Response(
            {"detail": "Successfully logged out."},
            status=status.HTTP_200_OK,
        )
        clear_refresh_cookie(response)
        return response


class ProfilePictureUploadView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def patch(self, request):
        from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

        serializer = ProfilePictureUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        image = serializer.validated_data["profile_picture"]
        extensions = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
        }
        extension = extensions[image.content_type]

        new_key = generate_object_key(
            prefix=f"users/{request.user.pk}/profile-pictures",
            extension=extension,
        )
        old_key = request.user.profile_picture_key

        try:
            upload_fileobj(
                image,
                object_key=new_key,
                content_type=image.content_type,
                cache_control="private, max-age=300",
            )
        except StorageError:
            logger.exception("Profile picture upload failed.")
            return Response(
                {"detail": "Could not upload profile picture."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        request.user.profile_picture_key = new_key

        try:
            request.user.save(update_fields=["profile_picture_key"])
        except Exception:
            logger.exception("Failed to update profile picture in database")
            enqueue_storage_cleanup(
                [{"object_key": new_key, "upload_id": "", "status": "completed"}]
            )
            dispatch_pending_cleanups()
            raise

        if old_key:
            enqueue_storage_cleanup(
                [{"object_key": old_key, "upload_id": "", "status": "completed"}]
            )
            dispatch_pending_cleanups()

        return Response(
            UserSerializer(
                request.user,
                context={"request": request},
            ).data,
            status=status.HTTP_200_OK,
        )


class ProfilePictureView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ProfilePictureThrottle]

    def get(self, request, user_id):
        user = User.objects.filter(pk=user_id).only("profile_picture_key").first()
        if not user or not user.profile_picture_key:
            raise NotFound("Profile picture not found.")

        url = generate_download_url(
            user.profile_picture_key,
            expires_in=300,
        )
        return HttpResponseRedirect(url)


class VerifyEmailView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ActionTokenConfirmThrottle]

    def post(self, request):
        serializer = VerifyEmailSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        verified = ActionTokenService.verify_email(serializer.validated_data["token"])
        if not verified:
            return Response(
                {"detail": "This verification link is invalid or has expired!"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {"detail": "Your email has been verified successfully."},
            status=status.HTTP_200_OK,
        )


class ResendVerificationView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ResendVerificationThrottle]

    def post(self, request):
        serializer = ResendVerificationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        email = serializer.validated_data["email"]
        user = User.objects.filter(
            email__iexact=email,
            is_verified=False,
        ).first()

        if user:
            ActionTokenService.create_token(
                user=user,
                purpose=ActionToken.Purpose.EMAIL_VERIFICATION,
                target_email=user.email,
            )

        return Response(
            {
                "detail": "If an unverified account exists for this email, a verification email will be sent!"
            },
            status=status.HTTP_200_OK,
        )


class PasswordResetRequestView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PasswordResetThrottle]

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        email = serializer.validated_data["email"]
        user = User.objects.filter(
            email__iexact=email,
            is_verified=True,
            auth_provider=User.AuthProvider.EMAIL,
        ).first()

        if user:
            ActionTokenService.create_token(
                user=user,
                purpose=ActionToken.Purpose.PASSWORD_RESET,
                target_email=user.email,
                expires_in=timedelta(minutes=5),
            )
        return Response(
            {
                "detail": "If an account with this email exists, a password reset link will be sent!"
            },
            status=status.HTTP_200_OK,
        )

    def throttled(self, request, wait):
        wait_text = (
            precisedelta(timedelta(seconds=max(1, int(wait))), format="%d")
            if wait is not None
            else "a moment"
        )
        raise Throttled(
            wait=wait,
            detail=f"Too many reset requests. Please try again after {wait_text}!",
        )


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ActionTokenConfirmThrottle]

    def post(self, request):
        serializer = PasswordRequestConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        success = ActionTokenService.reset_password(
            raw_token=serializer.validated_data["token"],
            new_password=serializer.validated_data["new_password"],
        )

        if not success:
            return Response(
                {"detail": "The password reset link is invalid or has expired."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {"detail": "Your password has been reset."},
            status=status.HTTP_200_OK,
        )


class EmailChangeRequestView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [EmailChangeThrottle]

    def post(self, request):
        if request.user.auth_provider != User.AuthProvider.EMAIL:
            return Response(
                {"detail": "Email changes are only supported for email/password accounts."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        last_change = request.user.last_email_change_at
        if last_change:
            allowed_at = last_change + EMAIL_CHANGE_COOLDOWN
            if timezone.now() < allowed_at:
                return Response(
                    {
                        "detail": "You can change your email again after your cooldown expires!",
                        "allowed_at": allowed_at,
                    },
                    status=status.HTTP_429_TOO_MANY_REQUESTS,
                )

        serializer = EmailChangeRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        new_email = serializer.validated_data["email"]
        if new_email.lower() == request.user.email.lower():
            return Response(
                {"detail": "This is already your current email."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        ActionTokenService.create_token(
            user=request.user,
            purpose=ActionToken.Purpose.EMAIL_CHANGE,
            target_email=new_email,
            expires_in=timedelta(hours=1),
        )

        return Response(
            {
                "detail": "A confirmation link has been sent to your new email address."
            },
            status=status.HTTP_200_OK,
        )


class EmailChangeConfirmView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ActionTokenConfirmThrottle]

    def post(self, request):
        serializer = EmailChangeConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        success = ActionTokenService.confirm_email_change(
            serializer.validated_data["token"]
        )

        if not success:
            return Response(
                {"detail": "This email-change link is invalid or has expired."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {"detail": "Your email address has been updated."},
            status=status.HTTP_200_OK,
        )

import logging
from rest_framework import generics, status
from users.models import ActionToken
from users.serializers import (
    UserSerializer,
    UserRegisterSerializer,
    ProfilePictureUploadSerializer,
    UserProfileUpdateSerializer,
    VerifyEmailSerializer,
    ResendVerificationSerializer,
    PasswordRequestConfirmSerializer,
    PasswordResetRequestSerializer,
    EmailChangeConfirmSerializer,
    EmailChangeRequestSerializer,
)
from rest_framework.permissions import IsAuthenticated, AllowAny
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.serializers import (
    TokenObtainPairSerializer,
    TokenRefreshSerializer,
)
from rest_framework_simplejwt.exceptions import TokenError
from django.conf import settings
from rest_framework.views import APIView
from datetime import timedelta
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from rest_framework.response import Response
from django.http import JsonResponse
from rest_framework.parsers import MultiPartParser, FormParser
from api.storage import (
    generate_object_key,
    upload_fileobj,
    delete_object,
    generate_download_url,
    StorageError,
)
from django.contrib.auth import get_user_model
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import NotFound
from django.http import HttpResponseRedirect
from users.services.action_token_service import ActionTokenService
from users.throttles import (
    ResendVerificationThrottle,
    EmailChangeThrottle,
    PasswordResetThrottle
)
from django.utils import timezone
from rest_framework.exceptions import Throttled
from humanize import precisedelta

logger = logging.getLogger(__name__)

User = get_user_model()

SAMESITE = settings.JWT_COOKIE_SAMESITE
HTTP_ONLY = settings.JWT_COOKIE_HTTP_ONLY
SECURE = settings.JWT_COOKIE_SECURE
ACCESS = settings.JWT_COOKIE_ACCESS
REFRESH = settings.JWT_COOKIE_REFRESH
REFRESH_COOKIE_PATH = "/api/auth/"

REFRESH_COOKIE_MAX_AGE = int(timedelta(days=7).total_seconds())
EMAIL_CHANGE_COOLDOWN = timedelta(days=90)


def set_refresh_cookie(response, token):
    response.set_cookie(
        key=REFRESH,
        value=token,
        max_age=REFRESH_COOKIE_MAX_AGE,
        httponly=HTTP_ONLY,
        secure=SECURE,
        samesite=SAMESITE,
        path=REFRESH_COOKIE_PATH,
    )


def clear_refresh_cookie(response):
    response.delete_cookie(key=REFRESH, path=REFRESH_COOKIE_PATH, samesite=SAMESITE)


@ensure_csrf_cookie
def csrf_view(request):
    return JsonResponse({"detail": "CSRF cookie set."})


class UserDetailView(generics.RetrieveUpdateAPIView):
    serializer_class = UserSerializer
    permission_classes = [IsAuthenticated]

    def get_serializer_class(self):
        if self.request.method == "PATCH":
            return UserProfileUpdateSerializer
        return UserSerializer

    def get_object(self):
        return self.request.user


class RegisterView(generics.CreateAPIView):
    permission_classes = [AllowAny]
    serializer_class = UserRegisterSerializer


class LoginView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    @method_decorator(csrf_protect)
    def post(self, request):
        serializer = TokenObtainPairSerializer(data=request.data)

        serializer.is_valid(raise_exception=True)

        tokens = serializer.validated_data

        access_token = tokens["access"]
        refresh_token = tokens["refresh"]

        response = Response({"access": access_token})

        set_refresh_cookie(response, refresh_token)

        return response


class RefreshView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    @method_decorator(csrf_protect)
    def post(self, request):
        refresh_token = request.COOKIES.get(REFRESH)

        if not refresh_token:
            return Response(
                {"detail": "Refresh token missing"}, status=status.HTTP_401_UNAUTHORIZED
            )

        serializer = TokenRefreshSerializer(data={"refresh": refresh_token})

        serializer.is_valid(raise_exception=True)

        tokens = serializer.validated_data

        access_token = tokens["access"]

        response = Response({"access": access_token})

        new_refresh_token = tokens.get("refresh")

        if new_refresh_token:
            set_refresh_cookie(response, new_refresh_token)

        return response


class LogoutView(APIView):
    permission_classes = [AllowAny]

    @method_decorator(csrf_protect)
    def post(self, request):
        refresh_token = request.COOKIES.get(REFRESH)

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
            prefix=(f"users/{request.user.pk}/profile-pictures"), extension=extension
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
            logger.exception("Profile Picture upload failed.")
            return Response(
                {"detail": "Could not upload profile_picture"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        request.user.profile_picture_key = new_key

        try:
            request.user.save(update_fields=["profile_picture_key"])
        except Exception:
            logger.exception("Failed to update profile picture in database")

            try:
                delete_object(new_key)
            except StorageError:
                logger.exception("Failed to clean up uploaded profile picture")

            raise
        if old_key:
            try:
                delete_object(old_key)
            except StorageError:
                logger.exception("Failed to delete old profile picture.")

        return Response(
            UserSerializer(
                request.user,
                context={"request": request},
            ).data,
            status=status.HTTP_200_OK,
        )


class ProfilePictureView(APIView):
    permission_classes = [AllowAny]

    def get(self, request, user_id):
        user = get_object_or_404(User, pk=user_id)

        if not user.profile_picture_key:
            raise NotFound("Profile picture not found!")

        url = generate_download_url(
            user.profile_picture_key,
            expires_in=300,
        )

        return HttpResponseRedirect(url)


class VerifyEmailView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = VerifyEmailSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        token = serializer.validated_data["token"]

        verified = ActionTokenService.verify_email(token)

        if not verified:
            return Response(
                {"detail": "This verification link is invalid or has expired!"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {"detail": "You email has been verified successfully."},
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
            email=email,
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
        serializers = PasswordResetRequestSerializer(data=request.data)
        serializers.is_valid(raise_exception=True)

        email = serializers.validated_data["email"]

        user = User.objects.filter(
            email=email,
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
        raise Throttled(
            detail= f"Too many reset requests. Please try again after {precisedelta(timedelta(seconds=wait), format="%d")}!",
        )


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = PasswordRequestConfirmSerializer(data=request.data)

        serializer.is_valid(raise_exception=True)

        success = ActionTokenService.reset_password(
            raw_token=serializer.validated_data["token"],
            new_password=serializer.validated_data["new_password"],
        )

        if not success:
            return Response(
                {"detail": "The password reset link is invalid or has expired"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {"detail": "Your password has been reset."}, status=status.HTTP_200_OK
        )


class EmailChangeRequestView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [EmailChangeThrottle]

    def post(self, request):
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

        new_email = serializer.validated_data["new_email"]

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
                "detail": (
                    "A confirmation link has been sent to your new email address."
                )
            },
            status=status.HTTP_200_OK,
        )


class EmailChangeConfirmView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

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

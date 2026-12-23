from django.urls import path

from .views import (
    EmailChangeConfirmView,
    EmailChangeRequestView,
    LoginView,
    LogoutView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    ProfilePictureUploadView,
    ProfilePictureView,
    RefreshView,
    RegisterView,
    ResendVerificationView,
    UserDetailView,
    VerifyEmailView,
    csrf_view,
)

urlpatterns = [
    path("csrf/", csrf_view, name="csrf"),
    path("register/", RegisterView.as_view(), name="register"),
    path("login/", LoginView.as_view(), name="login"),
    path("refresh/", RefreshView.as_view(), name="refresh"),
    path("logout/", LogoutView.as_view(), name="logout"),
    path("me/", UserDetailView.as_view(), name="me"),
    path(
        "profile-picture/",
        ProfilePictureUploadView.as_view(),
        name="profile-picture-upload",
    ),
    path(
        "profile-picture/<int:user_id>/",
        ProfilePictureView.as_view(),
        name="profile-picture",
    ),
    path("verify-email/", VerifyEmailView.as_view(), name="verify-email"),
    path(
        "resend-verification/",
        ResendVerificationView.as_view(),
        name="resend-verification",
    ),
    path(
        "password-reset/",
        PasswordResetRequestView.as_view(),
        name="password-reset",
    ),
    path(
        "password-reset/confirm/",
        PasswordResetConfirmView.as_view(),
        name="password-reset-confirm",
    ),
    path(
        "email-change/",
        EmailChangeRequestView.as_view(),
        name="email-change",
    ),
    path(
        "email-change/confirm/",
        EmailChangeConfirmView.as_view(),
        name="email-change-confirm",
    ),
]

from django.urls import path

from .views import (
    csrf_view,
    LoginView,
    RefreshView,
    LogoutView,
    UserDetailView,
    ProfilePictureView,
    ProfilePictureUploadView,
)

urlpatterns = [
    path("csrf/", csrf_view, name="csrf"),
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
]

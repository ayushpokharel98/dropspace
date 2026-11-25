from django.urls import path

from .views import (
    csrf_view,
    LoginView,
    RefreshView,
    LogoutView,
    UserDetailView
)

urlpatterns = [
    path("csrf/", csrf_view, name="csrf"),
    path("login/", LoginView.as_view(), name="login"),
    path("refresh/", RefreshView.as_view(), name="refresh"),
    path("logout/", LogoutView.as_view(), name="logout"),
    path("me/", UserDetailView.as_view(), name="me")
]

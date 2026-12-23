from django.contrib import admin
from django.urls import include, path

from api.views import health_view, ready_view

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/health/", health_view, name="health"),
    path("api/ready/", ready_view, name="ready"),
    path("api/auth/", include("users.urls")),
    path("api/drive/", include("drive.urls")),
]

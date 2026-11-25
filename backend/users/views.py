from rest_framework import generics, status
from users.serializers import (
    UserSerializer,
    UserRegisterSerializer,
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

SAMESITE = settings.JWT_COOKIE_SAMESITE
HTTP_ONLY = settings.JWT_COOKIE_HTTP_ONLY
SECURE = settings.JWT_COOKIE_SECURE
ACCESS = settings.JWT_COOKIE_ACCESS
REFRESH = settings.JWT_COOKIE_REFRESH
REFRESH_COOKIE_PATH = "/api/auth/"

REFRESH_COOKIE_MAX_AGE = int(timedelta(days=7).total_seconds())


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
    return JsonResponse({
        "detail": "CSRF cookie set."
    })


class UserDetailView(generics.RetrieveAPIView):
    serializer_class = UserSerializer
    permission_classes = [IsAuthenticated]

    def get_object(self):
        return self.request.user


class RegisterView(generics.CreateAPIView):
    permission_classes = [AllowAny]
    serializer_class = UserRegisterSerializer


class LoginView(APIView):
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
                {"detail", "Refresh token missing"}, status=status.HTTP_401_UNAUTHORIZED
            )
            
        serializer = TokenRefreshSerializer(
            data = {"refresh": refresh_token}
        )
        
        serializer.is_valid(raise_exception=True)
        
        tokens = serializer.validated_data
        
        access_token = tokens["access"]
        
        response = Response({
            "access": access_token
        })
        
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
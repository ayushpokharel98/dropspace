from rest_framework.throttling import AnonRateThrottle, UserRateThrottle


class LoginThrottle(AnonRateThrottle):
    scope = "auth_login"


class RegisterThrottle(AnonRateThrottle):
    scope = "auth_register"


class RefreshThrottle(AnonRateThrottle):
    scope = "auth_refresh"


class ActionTokenConfirmThrottle(AnonRateThrottle):
    scope = "auth_token_confirm"


class ResendVerificationThrottle(AnonRateThrottle):
    scope = "resend_verification"


class PasswordResetThrottle(AnonRateThrottle):
    scope = "password_reset"


class EmailChangeThrottle(UserRateThrottle):
    scope = "email_change"


class ProfilePictureThrottle(AnonRateThrottle):
    scope = "profile_picture"

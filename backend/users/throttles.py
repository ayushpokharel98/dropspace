from rest_framework.throttling import AnonRateThrottle

class ResendVerificationThrottle(AnonRateThrottle):
    scope = "resend_verification"
    
class PasswordResetThrottle(AnonRateThrottle):
    scope = "password_reset"
    
class EmailChangeThrottle(AnonRateThrottle):
    scope = "email_change"
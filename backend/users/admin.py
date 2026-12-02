from django.contrib import admin
from .models import CustomUser, ActionToken

admin.site.register(CustomUser)
admin.site.register(ActionToken)
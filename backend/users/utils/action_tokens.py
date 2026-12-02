import hashlib
import secrets

def generate_action_token():
    raw_token = secrets.token_urlsafe(32)
    
    token_hash = hashlib.sha256(
        raw_token.encode("utf-8")
    ).hexdigest()
    
    return raw_token, token_hash


def hash_action_token(raw_token: str):
    return hashlib.sha256(
        raw_token.encode("utf-8")
    ).hexdigest()
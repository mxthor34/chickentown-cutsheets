"""Minimal Supabase REST/Auth client for the station agent (stdlib only)."""
import json
import urllib.error
import urllib.parse
import urllib.request


class ApiError(Exception):
    def __init__(self, status, message, code=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


class SupabaseClient:
    def __init__(self, base_url, anon_key):
        self.base = base_url.rstrip("/")
        self.anon = anon_key

    def _request(self, method, path, body=None, token=None, prefer=None):
        url = self.base + path
        headers = {
            "apikey": self.anon,
            "Authorization": "Bearer " + (token or self.anon),
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                text = response.read().decode("utf-8")
                return json.loads(text) if text else None
        except urllib.error.HTTPError as exc:
            text = exc.read().decode("utf-8", "replace")
            message, code = text, None
            try:
                parsed = json.loads(text)
                message = parsed.get("message") or parsed.get("error") or text
                code = parsed.get("code")
            except (ValueError, AttributeError):
                pass
            raise ApiError(exc.code, message, code) from exc

    def login(self, email, password):
        result = self._request(
            "POST", "/auth/v1/token?grant_type=password",
            {"email": email, "password": password},
        )
        token = result.get("access_token") if isinstance(result, dict) else None
        if not token:
            raise ApiError(401, "Station login did not return an access token")
        return token

    def get(self, table, query, token):
        return self._request("GET", "/rest/v1/" + table + "?" + query, token=token)

    def rpc(self, name, params, token):
        return self._request("POST", "/rest/v1/rpc/" + name, params, token=token)

    def insert(self, table, body, token, prefer="return=representation"):
        return self._request(
            "POST", "/rest/v1/" + table, body, token=token, prefer=prefer
        )

    def weigh_event(self, payload, token):
        return self._request("POST", "/functions/v1/weigh-event", payload, token=token)

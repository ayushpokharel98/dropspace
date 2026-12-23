import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://backend:8000";
const MANIFEST = JSON.parse(open(__ENV.MANIFEST_PATH || "/data/manifest.json"));
const USERS = MANIFEST.users;
const PUBLIC_TOKENS = MANIFEST.public_tokens;

export const options = {
  scenarios: {
    mixed: {
      executor: "constant-vus",
      vus: Number(__ENV.VUS || 10),
      duration: __ENV.DURATION || "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.05"],
  },
};

export default function () {
  const idx = (__VU - 1) % USERS.length;
  const user = USERS[idx];
  const headers = {
    Authorization: `Bearer ${user.access}`,
    "Content-Type": "application/json",
  };

  const roll = Math.random();

  if (roll < 0.30) {
    // Browse root & subfolder
    const r = http.get(`${BASE_URL}/api/drive/folders/root/`, { headers, tags: { name: "folder_root" } });
    check(r, { "root 200": (res) => res.status === 200 });
  } else if (roll < 0.45) {
    // Drive search
    const r = http.get(`${BASE_URL}/api/drive/search/?q=doc`, { headers, tags: { name: "drive_search" } });
    check(r, { "search 200": (res) => res.status === 200 });
  } else if (roll < 0.60) {
    // Public share read + preview URL generation
    const tok = PUBLIC_TOKENS[__ITER % PUBLIC_TOKENS.length];
    const r = http.get(`${BASE_URL}/api/drive/share/public/${tok}/`, { tags: { name: "public_share_read" } });
    check(r, { "public 200": (res) => res.status === 200 });
  } else if (roll < 0.72) {
    // Shared With Me / By Me
    const r = http.get(`${BASE_URL}/api/drive/share/users/with-me/`, { headers, tags: { name: "shared_with_me" } });
    check(r, { "with-me 200": (res) => res.status === 200 });
  } else if (roll < 0.85 && user.file_id) {
    // Presigned download URL + direct RustFS GET
    const r = http.get(`${BASE_URL}/api/drive/files/${user.file_id}/download/`, { headers, tags: { name: "download_url" } });
    check(r, { "dl-url 200": (res) => res.status === 200 });
    if (r.status === 200) {
      const url = r.json("url");
      const s3 = http.get(url, { tags: { name: "rustfs_get" } });
      check(s3, { "rustfs get 200": (res) => res.status === 200 });
    }
  } else if (roll < 0.95) {
    // Full direct-to-RustFS upload flow (initiate -> PUT -> complete -> delete)
    const body = "X".repeat(1024);
    const init = http.post(
      `${BASE_URL}/api/drive/uploads/initiate/`,
      JSON.stringify({
        folder_id: "root",
        filename: `lt_${__VU}_${__ITER}.txt`,
        size: body.length,
        mime_type: "text/plain",
      }),
      { headers, tags: { name: "upload_init" } },
    );
    check(init, { "init 201": (res) => res.status === 201 });
    if (init.status === 201) {
      const fid = init.json("file_id");
      const putUrl = init.json("upload_url");
      const putRes = http.put(putUrl, body, {
        headers: { "Content-Type": "text/plain" },
        tags: { name: "rustfs_put" },
      });
      check(putRes, { "rustfs put 200": (res) => res.status === 200 });
      if (putRes.status === 200) {
        const comp = http.post(`${BASE_URL}/api/drive/uploads/${fid}/complete/`, "{}", {
          headers,
          tags: { name: "upload_complete" },
        });
        check(comp, { "complete 200": (res) => res.status === 200 });
        http.del(`${BASE_URL}/api/drive/files/${fid}/`, null, { headers, tags: { name: "file_delete" } });
      }
    }
  } else {
    // User search
    const r = http.get(`${BASE_URL}/api/drive/share/users/search/?q=ltuser1`, { headers, tags: { name: "user_search" } });
    check(r, { "user-search 200": (res) => res.status === 200 });
  }

  sleep(0.1);
}

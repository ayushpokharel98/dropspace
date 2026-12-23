"""
Isolated Python concurrent benchmark driver (fallback / companion to k6).
Runs staged mixed workloads against the isolated dropspace_loadtest stack AND
runs a separate direct-to-RustFS 1 MiB PUT/GET throughput benchmark.
Prints real JSON metrics (RPS, P50/P95/P99, error rate per endpoint).
"""
import concurrent.futures
import json
import os
import random
import statistics
import sys
import time
import urllib.error
import urllib.request

BASE_URL = os.environ.get("BASE_URL", "http://127.0.0.1:28000")
MANIFEST_PATH = os.environ.get("MANIFEST_PATH", "loadtests/results/manifest.json")


def _percentile(values, pct):
    if not values:
        return 0.0
    s = sorted(values)
    k = (len(s) - 1) * (pct / 100.0)
    f = int(k)
    c = min(f + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (k - f)


def _req(url, method="GET", headers=None, data=None, timeout=15):
    t0 = time.perf_counter()
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            return resp.status, body, (time.perf_counter() - t0) * 1000.0
    except urllib.error.HTTPError as e:
        return e.code, e.read(), (time.perf_counter() - t0) * 1000.0
    except Exception:
        return 0, b"", (time.perf_counter() - t0) * 1000.0


def run_mixed_stage(manifest, vus, duration_sec):
    users = manifest["users"]
    pub_tokens = manifest["public_tokens"]
    end_at = time.monotonic() + duration_sec
    latencies = []
    by_op = {}
    errors = 0
    total = 0
    status_counts = {}

    def worker(worker_id):
        nonlocal errors, total
        local_lat = []
        local_ops = {}
        local_statuses = {}
        local_err = 0
        local_tot = 0
        it = 0
        user = users[worker_id % len(users)]
        headers = {
            "Authorization": f"Bearer {user['access']}",
            "Content-Type": "application/json",
        }
        rng = random.Random(worker_id * 1000 + int(vus))

        while time.monotonic() < end_at:
            it += 1
            roll = rng.random()
            if roll < 0.30:
                op = "folder_root"
                code, _, ms = _req(f"{BASE_URL}/api/drive/folders/root/", headers=headers)
            elif roll < 0.45:
                op = "drive_search"
                code, _, ms = _req(f"{BASE_URL}/api/drive/search/?q=doc", headers=headers)
            elif roll < 0.60 and pub_tokens:
                op = "public_share_read"
                tok = pub_tokens[it % len(pub_tokens)]
                code, _, ms = _req(f"{BASE_URL}/api/drive/share/public/{tok}/")
            elif roll < 0.72:
                op = "shared_with_me"
                code, _, ms = _req(f"{BASE_URL}/api/drive/share/users/with-me/", headers=headers)
            elif roll < 0.85:
                op = "user_search"
                code, _, ms = _req(f"{BASE_URL}/api/drive/share/users/search/?q=ltuser1", headers=headers)
            elif roll < 0.94 and user.get("file_id"):
                op = "download_presign"
                code, _, ms = _req(f"{BASE_URL}/api/drive/files/{user['file_id']}/download/", headers=headers)
            else:
                op = "upload_init_abort"
                payload = json.dumps({
                    "folder_id": "root",
                    "filename": f"lt_{worker_id}_{it}.txt",
                    "size": 1024,
                    "mime_type": "text/plain",
                }).encode()
                code, body, ms = _req(
                    f"{BASE_URL}/api/drive/uploads/initiate/",
                    method="POST",
                    headers=headers,
                    data=payload,
                )
                if code == 201:
                    fid = json.loads(body)["file_id"]
                    _req(f"{BASE_URL}/api/drive/uploads/{fid}/abort/", method="POST", headers=headers)

            local_tot += 1
            local_statuses[str(code)] = local_statuses.get(str(code), 0) + 1
            if code < 200 or code >= 400:
                local_err += 1
            local_lat.append(ms)
            local_ops.setdefault(op, []).append(ms)

        return local_tot, local_err, local_lat, local_ops, local_statuses

    t_start = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=vus) as ex:
        futures = [ex.submit(worker, w) for w in range(vus)]
        for fut in concurrent.futures.as_completed(futures):
            lt, le, ll, lo, ls = fut.result()
            total += lt
            errors += le
            latencies.extend(ll)
            for k, vals in lo.items():
                by_op.setdefault(k, []).extend(vals)
            for k, cnt in ls.items():
                status_counts[k] = status_counts.get(k, 0) + cnt
    elapsed = max(0.001, time.monotonic() - t_start)

    op_summary = {
        k: {
            "count": len(v),
            "p50_ms": round(_percentile(v, 50), 1),
            "p95_ms": round(_percentile(v, 95), 1),
            "p99_ms": round(_percentile(v, 99), 1),
        }
        for k, v in sorted(by_op.items())
    }
    return {
        "vus": vus,
        "duration_s": round(elapsed, 2),
        "requests": total,
        "errors": errors,
        "error_rate_pct": round((errors / total * 100.0) if total else 0.0, 2),
        "rps": round(total / elapsed, 2),
        "p50_ms": round(_percentile(latencies, 50), 1),
        "p95_ms": round(_percentile(latencies, 95), 1),
        "p99_ms": round(_percentile(latencies, 99), 1),
        "status_counts": dict(sorted(status_counts.items())),
        "by_op": op_summary,
    }


def run_rustfs_direct_benchmark(manifest, concurrency=16, ops_per_worker=10, size_bytes=1024 * 1024):
    """Benchmark direct PUT & GET against isolated RustFS via boto3 presigned URLs."""
    import boto3
    from botocore.config import Config

    s3 = boto3.client(
        "s3",
        endpoint_url=os.environ.get("RUSTFS_URL", "http://127.0.0.1:29000"),
        region_name="us-east-1",
        aws_access_key_id="lt_access_key",
        aws_secret_access_key="lt_secret_key_12345",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )
    bucket = "dropspace-lt"
    data = b"R" * size_bytes

    put_ms, get_ms, errs = [], [], 0

    def task(i):
        nonlocal errs
        key = f"bench/obj_{i}.bin"
        put_url = s3.generate_presigned_url(
            "put_object",
            Params={"Bucket": bucket, "Key": key, "ContentType": "application/octet-stream", "ContentLength": size_bytes},
            ExpiresIn=300,
        )
        c1, _, ms1 = _req(
            put_url,
            method="PUT",
            headers={"Content-Type": "application/octet-stream", "Content-Length": str(size_bytes)},
            data=data,
        )
        get_url = s3.generate_presigned_url(
            "get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=300
        )
        c2, _, ms2 = _req(get_url, method="GET")
        s3.delete_object(Bucket=bucket, Key=key)
        return c1, ms1, c2, ms2

    total_ops = concurrency * ops_per_worker
    t0 = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as ex:
        for c1, ms1, c2, ms2 in ex.map(task, range(total_ops)):
            if c1 == 200:
                put_ms.append(ms1)
            else:
                errs += 1
            if c2 == 200:
                get_ms.append(ms2)
            else:
                errs += 1
    elapsed = max(0.001, time.monotonic() - t0)
    total_mib = (len(put_ms) + len(get_ms)) * (size_bytes / (1024 * 1024))
    return {
        "concurrency": concurrency,
        "object_size_mib": round(size_bytes / (1024 * 1024), 2),
        "total_puts": len(put_ms),
        "total_gets": len(get_ms),
        "errors": errs,
        "elapsed_s": round(elapsed, 2),
        "aggregate_throughput_mib_s": round(total_mib / elapsed, 2),
        "put_p50_ms": round(_percentile(put_ms, 50), 1),
        "put_p95_ms": round(_percentile(put_ms, 95), 1),
        "get_p50_ms": round(_percentile(get_ms, 50), 1),
        "get_p95_ms": round(_percentile(get_ms, 95), 1),
    }


if __name__ == "__main__":
    with open(MANIFEST_PATH, "r", encoding="utf-8-sig") as fh:
        manifest = json.load(fh)
    mode = sys.argv[1] if len(sys.argv) > 1 else "mixed"
    if mode == "rustfs":
        print(json.dumps(run_rustfs_direct_benchmark(manifest, concurrency=int(sys.argv[2] if len(sys.argv) > 2 else 16)), indent=2))
    else:
        stages = [int(x) for x in sys.argv[2:]] if len(sys.argv) > 2 else [10, 25, 50, 100, 200]
        dur = int(os.environ.get("STAGE_DURATION", "15"))
        results = []
        for vus in stages:
            res = run_mixed_stage(manifest, vus, dur)
            results.append(res)
            print(json.dumps(res), flush=True)

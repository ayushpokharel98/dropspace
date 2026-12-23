# DropSpace Scalability & Concurrency Report

**Date**: 2026-12-23  
**Stack Tested**: Isolated `dropspace_loadtest` stack ([docker-compose.loadtest.yml](../docker-compose.loadtest.yml)) — Gunicorn (`4 workers × 4 threads = 16` concurrent threads), PostgreSQL 18 (`max_connections=200`, `shared_buffers=256MB`, `tmpfs`), Redis 7, Celery worker (`concurrency=4`), RustFS 1.0.5 (`lt_rustfs_data` disposable volume).  
**Environment**: Docker Desktop on Windows WSL2 (`Kernel 6.6.114.1-microsoft-standard-WSL2`, **24 logical CPUs**, **7.615 GiB RAM** allocated to Docker).  
**Driver Used**: [loadtests/bench_driver.py](../loadtests/bench_driver.py) (Python `ThreadPoolExecutor` + `urllib.request`, non-keepalive HTTP/1.1). A companion k6 script is also provided at [loadtests/k6_mixed_workload.js](../loadtests/k6_mixed_workload.js).

> [!NOTE]
> Throttling ceilings were relaxed *only* inside the isolated `docker-compose.loadtest.yml` stack so tests measured real backend/DB/storage capacity instead of intentional HTTP `429` rate limits. No dev or production volumes were touched.

---

## 1. Mixed API Workload Mix (100 Seeded Users)

Each virtual user (VU) looped continuously across:
- `30%` `GET /api/drive/folders/root/` (authenticated folder browsing + quota)
- `15%` `GET /api/drive/search/?q=doc` (authenticated Drive search)
- `15%` `GET /api/drive/share/public/<token>/` (anonymous public share read)
- `12%` `GET /api/drive/share/users/with-me/` (user-to-user shared listing)
- `13%` `GET /api/drive/share/users/search/?q=ltuser1` (recipient prefix search)
- `9%` `GET /api/drive/files/<id>/download/` (SigV4 presigned URL generation)
- `6%` `POST /api/drive/uploads/initiate/` + `POST /abort/` (multipart/single reservation & cleanup lifecycle)

*(Direct file byte transfers to RustFS were benchmarked separately in Section 4.)*

---

## 2. Staged Mixed-Workload Results

### Run A — Full Staged Sweep (`10 → 25 → 50 → 100 → 200 → 500` VUs, 12s each, sequential)

| VUs | Duration (s) | Requests | Errors | Error Rate | RPS | P50 (ms) | P95 (ms) | P99 (ms) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **10** | 12.06 | 2,953 | 0 | **0.00%** | **244.84** | 29.0 | 66.4 | 136.0 |
| **25** | 12.11 | 2,571 | 2 | **0.08%** | **212.32** | 77.4 | 205.7 | 975.4 |
| **50** | 13.78 | 2,529 | 1 | **0.04%** | **183.46** | 176.2 | 446.0 | 2,571.0 |
| **100** | 12.65 | 2,622 | 0 | **0.00%** | **207.27** | 168.9 | 1,434.2 | 1,577.0 |
| **200** | 12.91 | 2,448 | 3 | **0.12%** | **189.57** | 846.4 | 2,621.9 | 3,132.7 |
| **500** | 12.87 | 12,245 | 9,439 | **77.08%** | 951.18* | 169.1 | 1,941.1 | 2,576.5 |

*\*Run A did not record an HTTP status-code histogram, so the 9,439 errors in Run A's 500-VU stage cannot be attributed with certainty. Fast-failing requests inflated apparent RPS to 951.18.*

### Run B — Diagnostic Verification (`200` and `500` VUs, 10s each, with HTTP status histogram)

| VUs | Duration (s) | Requests | Errors | Error Rate | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Status Histogram |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **200** | 10.89 | 3,033 | 0 | **0.00%** | **278.56** | 441.1 | 1,424.5 | 1,648.1 | `200: 2737`, `201: 296` |
| **500** | 12.90 | 2,529 | 5 | **0.20%** | **196.05** | 1,680.5 | 5,918.4 | 6,295.5 | `200: 2245`, `201: 279`, `0 (network/client): 5` |

**Per-operation P95 latency (Run A, 10 → 200 VUs, ms)**:

| Operation | 10 VUs | 25 VUs | 50 VUs | 100 VUs | 200 VUs |
|---|---:|---:|---:|---:|---:|
| `folder_root` | 64.0 | 205.8 | 452.5 | 1,448.1 | 2,572.8 |
| `drive_search` | 60.4 | 196.5 | 429.3 | 1,420.7 | 2,716.6 |
| `public_share_read` | 57.5 | 183.7 | 405.7 | 1,401.1 | 2,624.6 |
| `shared_with_me` | 51.7 | 159.9 | 385.7 | 1,339.9 | 2,571.0 |
| `user_search` | 60.6 | 189.0 | 411.3 | 1,384.4 | 2,018.9 |
| `download_presign` | 60.1 | 208.6 | 469.7 | 1,411.7 | 2,829.1 |
| `upload_init_abort` | 124.1 | 753.5 | 537.3 | 1,498.9 | 2,606.5 |

Notice that **every endpoint scales together linearly in P95 latency** above 16–25 VUs—proving queueing happens *before* application handlers rather than inside one slow SQL query.

---

## 3. Resource & Database Measurements

### Container Resource Snapshots (`docker stats --no-stream`, post-load snapshot)
| Container | Run A Snapshot | Run A Mem | Run B / Earlier Snapshot |
|---|---|---|---|
| `backend` | 6.98% CPU | 299.5 MiB / 7.615 GiB | 0.09% CPU / 306.1 MiB |
| `celery` | 0.20% CPU | 425.9 MiB / 7.615 GiB | 0.16% CPU / 287.4 MiB |
| `db` (Postgres 18) | 0.06% CPU | 123.6 MiB / 7.615 GiB | 3.98% CPU / 88.36 MiB |
| `redis` | 0.44% CPU | 6.598 MiB / 7.615 GiB | 3.46% CPU / 4.242 MiB |
| `rustfs` | 0.04% CPU | 40.61 MiB / 7.615 GiB | 0.13% CPU / 42.46 MiB |

*(Note: `docker stats` was sampled immediately after the Python driver exited, so CPU reflects idle/wind-down rather than peak saturation; memory footprints reflect warm post-load RSS. Zero container restarts or OOM events occurred.)*

### PostgreSQL Connections (`pg_stat_activity`)
- `idle`: **16** (matches Gunicorn's `4 workers × 4 threads = 16` persistent connections via `DB_CONN_MAX_AGE=60`).
- `active`: **1** (the inspection query).
- Total far below `max_connections=200`.

### PostgreSQL `EXPLAIN ANALYZE` — Share User Search (100 rows)
```text
Limit  (cost=5.89..5.92 rows=12 width=52) (actual time=0.102..0.104 rows=11.00 loops=1)
  ->  Sort  (cost=5.89..5.94 rows=21 width=52) (actual time=0.101..0.102 rows=11.00 loops=1)
        Sort Method: quicksort  Memory: 26kB
        ->  Seq Scan on users_customuser  (cost=0.00..5.43 rows=21 width=52) (actual time=0.013..0.075 rows=11.00 loops=1)
              Filter: (is_active AND is_verified AND (
                (lower(username) COLLATE "C" ~~ 'ltuser1%') OR
                (lower(first_name) COLLATE "C" ~~ 'ltuser1%') OR
                (lower(last_name) COLLATE "C" ~~ 'ltuser1%') OR
                (lower(email) COLLATE "C" ~~ 'ltuser1%')))
              Rows Removed by Filter: 89
Planning Time: 1.207 ms | Execution Time: 0.136 ms
```
At 100 users, PostgreSQL properly picks a 3-page `Seq Scan` (`0.136 ms`). At larger scale (10k+ users), adding a `Collate(Lower("email"), "C")` index alongside the existing username/first_name/last_name pattern indexes allows PostgreSQL to use a `BitmapOr` index scan across all 4 columns.

*(The `drive_fileobject` `EXPLAIN ANALYZE` query in the script failed with `column "name" does not exist`; not reported as verified.)*

### Redis (`INFO`)
- `connected_clients`: **29** (Gunicorn + Celery workers)
- `used_memory_human`: **2.27M** (`maxmemory_human: 0B`)
- `total_commands_processed`: **36,050**

---

## 4. Direct-to-RustFS Storage Benchmark

Executed inside the isolated `dropspace_loadtest` Docker network (against `rustfs:9000`) with `16` concurrent workers, `1.0 MiB` objects (`160 PUTs` + `160 GETs` = `320 MiB` total data moved):

| Metric | Measured Value |
|---|---|
| Concurrency | `16` |
| Object Size | `1.0 MiB` |
| PUTs / GETs | `160` / `160` |
| Errors | **`0`** |
| Elapsed Time | `1.4 s` |
| **Aggregate Throughput** | **`227.81 MiB/s`** |
| PUT P50 / P95 | `42.7 ms` / `78.0 ms` |
| GET P50 / P95 | `5.8 ms` / `35.4 ms` |

---

## 5. Bottleneck Analysis & Sustainable Concurrency Assessment

### First Bottleneck Identified
**Gunicorn thread pool (`4 workers × 4 threads = 16` concurrent request threads)** in a single `backend` container.
- **Evidence**:
  1. Throughput plateaus immediately at **`~183–278 RPS`** once active VUs exceed 16–25.
  2. P95 latency climbs proportionally with VU count across *every* endpoint simultaneously (66 ms @ 10 VUs -> 206 ms @ 25 -> 446 ms @ 50 -> 1.4 s @ 100 -> 1.4–2.6 s @ 200 -> 5.9 s @ 500).
  3. Memory (`~300 MiB` backend, `~124 MiB` Postgres, `~6.6 MiB` Redis, `~41 MiB` RustFS) and DB connections (`16/200`) remained lightly utilized.

### Realistic Sustainable Concurrency (Single Node Tested)

| Regime | Active Concurrent Users (VUs) | Real-World Equivalent* | Observed Behavior |
|---|---|---|---|
| **Comfortable / Crisp** | **10 – 25 active VUs** | ~100 – 400 typical browsing users | P95 **66 – 206 ms**, 0 – 0.08% errors, ~212–245 RPS |
| **Acceptable / Busy** | **50 – 100 active VUs** | ~500 – 1,500 typical browsing users | P95 **446 – 1,434 ms**, 0 – 0.04% errors, ~183–207 RPS |
| **Degraded (Queueing)** | **200 active VUs** | Bursty peak | P95 **1.4 – 2.6 s**, 0 – 0.12% errors |
| **Overloaded** | **500 active VUs** | Extreme flash crowd | P95 **5.9 s** (Run B, 0.2% client errors) and unstable back-to-back failure rate (Run A: 77.08%) |

*\*Real-world users pause 2–10s between clicks ("think time"); these benchmark VUs hammer the API continuously with 0s think time.*

### Scaling Recommendations
1. **Horizontal API scaling first**: Run 2–4 `backend` replicas behind Nginx (each `4w × 4t` uses ~300 MiB RAM and 16 DB connections). Watch `max_connections` (or add PgBouncer) once total Gunicorn threads exceed ~150.
2. **Add `HTTP keep-alive` & production Nginx proxy** in front of Gunicorn (with `proxy_http_version 1.1` and tuned `worker_connections`).
3. **Database indexing at scale**: Add `Collate(Lower("email"), "C")` index on `users_customuser` before exceeding ~10,000 users; add Redis `maxmemory` + `allkeys-lru` eviction policy or dedicated Redis DB separation for cache vs. Celery broker.
4. **Celery worker scaling**: Scale `celery` independently if async `ZipExportJob` traffic or large trash-purge batches grow. Keep **`celery_beat` at exactly 1 replica**.
5. **Re-test with realistic data & k6**: Benchmark with larger DB datasets (10k+ users, 100k+ files) and actual browser TLS + public S3 endpoint latency using [loadtests/k6_mixed_workload.js](../loadtests/k6_mixed_workload.js).

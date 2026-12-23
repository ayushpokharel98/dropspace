param(
    [int[]]$Stages = @(10, 25, 50, 100, 200),
    [int]$StageDuration = 15,
    [int]$UserCount = 100
)

$ErrorActionPreference = "Stop"
$Project = "dropspace_loadtest"
$ComposeFile = "docker-compose.loadtest.yml"
$OutDir = "loadtests/results"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "Starting isolated load-test stack ($Project)..."
docker compose -p $Project -f $ComposeFile up -d --build

try {
    Write-Host "Waiting for backend health..."
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:28000/api/health/" -UseBasicParsing -TimeoutSec 3
            if ($resp.StatusCode -eq 200) { break }
        } catch {}
        Start-Sleep -Seconds 2
    }

    Write-Host "Applying migrations in isolated DB..."
    docker compose -p $Project -f $ComposeFile exec -T backend python manage.py migrate --noinput

    Write-Host "Seeding $UserCount load-test users and objects..."
    $seedCode = Get-Content -Raw "loadtests/seed_loadtest.py"
    $manifestJson = $seedCode | docker compose -p $Project -f $ComposeFile exec -T -e "LOADTEST_USER_COUNT=$UserCount" backend python -
    [System.IO.File]::WriteAllText((Join-Path (Resolve-Path $OutDir) "manifest.json"), ($manifestJson -join "`n"), (New-Object System.Text.UTF8Encoding $false))

    Write-Host "Running mixed workload stages: $($Stages -join ', ') VUs (${StageDuration}s each)..."
    $env:BASE_URL = "http://127.0.0.1:28000"
    $env:MANIFEST_PATH = "$OutDir/manifest.json"
    $env:STAGE_DURATION = "$StageDuration"
    $stageArgs = $Stages | ForEach-Object { "$_" }
    python loadtests/bench_driver.py mixed @stageArgs | Tee-Object -FilePath "$OutDir/mixed_results.jsonl"

    Write-Host "Capturing container stats..."
    docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}" | Tee-Object -FilePath "$OutDir/docker_stats.txt"

    Write-Host "Running direct-to-RustFS throughput benchmark..."
    $env:RUSTFS_URL = "http://127.0.0.1:29000"
    python loadtests/bench_driver.py rustfs 16 | Tee-Object -FilePath "$OutDir/rustfs_results.json"
}
finally {
    Write-Host "Tearing down isolated load-test stack ($Project)..."
    docker compose -p $Project -f $ComposeFile down -v
}

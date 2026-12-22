module.exports = { apps: [
 { name: "cozzon-api", script: "dist/server.js", cwd: "/opt/cozzon/current", instances: 1, exec_mode: "fork", max_memory_restart: "600M", autorestart: true, kill_timeout: 15000 },
 { name: "cozzon-worker", script: "dist/worker.js", cwd: "/opt/cozzon/current", instances: 1, exec_mode: "fork", max_memory_restart: "600M", autorestart: true, kill_timeout: 45000 }
] };

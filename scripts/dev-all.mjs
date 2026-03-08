import { spawn } from 'node:child_process';

const children = [];
let shuttingDown = false;

function start(name, cmd, args) {
  const child = spawn(cmd, args, {
    stdio: 'inherit',
    shell: false,
    env: process.env,
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const reason = signal ? `${name} exited with signal ${signal}` : `${name} exited with code ${code ?? 0}`;
    console.error(`[dev:all] ${reason}. Stopping other process...`);
    shutdown(code ?? 0);
  });

  child.on('error', (error) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[dev:all] Failed to start ${name}: ${error.message}`);
    shutdown(1);
  });

  children.push(child);
}

function shutdown(exitCode) {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (!child.killed) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 500);
}

process.on('SIGINT', () => {
  if (shuttingDown) return;
  shuttingDown = true;
  shutdown(0);
});

process.on('SIGTERM', () => {
  if (shuttingDown) return;
  shuttingDown = true;
  shutdown(0);
});

start('agent', 'npm', ['run', 'dev:agent']);
start('web', 'npm', ['run', 'dev']);

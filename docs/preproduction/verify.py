#!/usr/bin/env python3
"""Verify the unapplied security patch in a fresh /tmp copy, never in the active app."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PATCH = Path(__file__).with_name('security-changes.patch')
TESTS = [
 'supabase/functions/_shared/request-access_test.ts',
 'supabase/functions/_shared/shared-usage_test.ts',
 'supabase/functions/submit-public-request/handler_test.ts',
 'supabase/functions/_shared/contact-authorization_test.ts',
 'supabase/functions/ufbot/app-tools_test.ts',
 'supabase/functions/ufbot-voice/client-frames_test.ts',
 'supabase/functions/_shared/core/ai/untrusted-history_test.ts',
 'supabase/functions/send-whatsapp-meta/media-url_test.ts',
]

def main():
 stage = Path(tempfile.mkdtemp(prefix='uberfix-preproduction-'))
 print(f'Isolated verification directory: {stage}', flush=True)
 for relative in ('src', 'supabase/functions', 'public'):
  source = ROOT / relative
  if source.exists():
   shutil.copytree(source, stage / relative, ignore=shutil.ignore_patterns('.git', 'node_modules'))
 for source in ROOT.iterdir():
  if source.is_file() and (source.name in ('package.json', 'index.html', 'components.json')
    or source.name.startswith(('tsconfig', 'vite.config', 'vitest.config', 'tailwind.config', 'postcss.config'))):
   shutil.copy2(source, stage / source.name)
 (stage / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
 env = dict(os.environ, UF_RUN_LIVE_INTEGRATION='false')
 commands = [
  ['patch', '--batch', '--forward', '-p1', '-i', str(PATCH)],
  ['deno', 'test', '--allow-env', '--allow-read', *TESTS],
  ['npm', 'run', 'test:unit', '--', '--maxWorkers=2'],
  ['oj', 'typecheck', '-b', '--noEmit'],
  ['deno', 'check', 'supabase/functions/api/index.ts', 'supabase/functions/submit-public-request/index.ts', 'supabase/functions/ufbot-voice/index.ts'],
 ]
 for command in commands:
  subprocess.run(command, cwd=stage, env=env, check=True)
 print('Patch and local checks passed. No migration, deployment or live data write was performed.', flush=True)
 print('SQL, real-role integration, email delivery and production behavior still need separate verification.', flush=True)

if __name__ == '__main__':
 main()

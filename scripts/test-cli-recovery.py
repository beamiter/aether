#!/usr/bin/env python3
"""Headless CLI recovery, completion and shell integration contract checks."""
import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path


def run(binary):
    with tempfile.TemporaryDirectory(prefix='aether-cli-recovery-') as temporary:
        root=Path(temporary)
        env=os.environ|{'HOME':str(root/'home'),'XDG_CONFIG_HOME':str(root/'config'),
                        'XDG_DATA_HOME':str(root/'data'),'XDG_CACHE_HOME':str(root/'cache')}
        for name in ['home','config','data','cache']:
            (root/name).mkdir()
        env.pop('AETHER_CONFIG',None)
        def command(*args,ok=True):
            result=subprocess.run([binary,*args],env=env,capture_output=True,text=True,timeout=10,check=False)
            assert (result.returncode==0)==ok,(args,result.stdout,result.stderr)
            return result
        path=Path(command('--config-path').stdout.strip())
        assert path==root/'config/aether/keybindings.toml'
        command('--init-config')
        assert path.stat().st_mode&0o777==0o600
        defaults=path.read_bytes()
        command('--init-config',ok=False)
        path.write_text('invalid = [')
        backup=path.with_suffix('.toml.bak')
        backup.write_text('also invalid = [')
        command('--restore-config-backup',ok=False)
        assert path.read_text()=='invalid = ['
        backup.write_bytes(defaults)
        command('--restore-config-backup')
        assert path.read_bytes()==defaults and backup.read_bytes()==defaults
        assert any(p.read_text()=='invalid = [' for p in path.parent.glob('*.before-restore-*'))
        assert json.loads(command('--check-config','--json').stdout)['valid']
        for shell in ['bash','zsh','fish','pwsh','powershell']:
            integration=command('--shell-integration',shell).stdout
            completion=command('--generate-completion',shell).stdout
            assert '133;' in integration and 'safe-mode' in completion
            assert command('--completion='+shell).stdout==completion
            if shell=='bash':
                subprocess.run(['/bin/bash','-n'],input=integration,text=True,check=True)
                subprocess.run(['/bin/bash','-n'],input=completion,text=True,check=True)
        command('--shell-integration=--shell-integration=bash',ok=False)
        command('--safe-mode','--execute','true',ok=False)
        assert path.read_bytes()==defaults
        print(json.dumps({'case':'PRODUCT.CLI.RECOVERY.001','result':'passed','checks':['private init','invalid backup fail-closed','atomic validated restore with preserved old file','four-shell print-only integration and completion','safe-mode grammar']}))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path)
    run(parser.parse_args().binary.resolve(strict=True))

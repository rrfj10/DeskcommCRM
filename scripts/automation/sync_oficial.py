#!/usr/bin/env python3
"""Cria/atualiza um PR de integração; nunca mescla a branch de destino."""
import json
import os
import subprocess
import tempfile
from pathlib import Path

PREFIXO = 'sync/oficial-'
OFICIAL = 'https://github.com/melgarafael/DeskcommCRM.git'


def git(*args):
    return subprocess.check_output(['git', *args], text=True, stderr=subprocess.PIPE).strip()


def gh(*args):
    return subprocess.check_output(['gh', *args], text=True, stderr=subprocess.PIPE).strip()


def ancestral(antes, depois):
    return subprocess.run(['git', 'merge-base', '--is-ancestor', antes, depois],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def integrar(ref):
    if ancestral(ref, 'HEAD'):
        return True
    try:
        git('merge', '--no-edit', ref)
        return True
    except subprocess.CalledProcessError:
        # Só um merge com arquivos não mesclados é tratado como conflito.
        # Falhas de disco, identidade ou hook continuam sendo erro do job.
        if not git('diff', '--name-only', '--diff-filter=U'):
            raise
        git('merge', '--abort')
        return False


def sincronizar(repo, destino='3f-custom', oficial=OFICIAL):
    if git('status', '--porcelain'):
        raise RuntimeError('A sincronização exige uma árvore de trabalho limpa.')
    git('fetch', 'origin', f'{destino}:refs/remotes/origin/{destino}')
    git('fetch', oficial, 'main:refs/remotes/sync-oficial/main')
    origem = git('rev-parse', 'refs/remotes/sync-oficial/main')
    base = f'refs/remotes/origin/{destino}'
    if ancestral(origem, base):
        print('A branch de destino já contém a main oficial consultada.')
        return
    prs = json.loads(gh('pr', 'list', '--repo', repo, '--base', destino, '--state', 'open',
                        '--limit', '100', '--json', 'number,headRefName,isDraft'))
    prs = [pr for pr in prs if pr['headRefName'].startswith(PREFIXO)]
    if len(prs) > 1:
        raise RuntimeError('Há mais de um PR automático aberto; revise antes de continuar.')
    existente = prs[0] if prs else None
    if existente:
        branch = existente['headRefName']
        git('fetch', 'origin', f'{branch}:refs/remotes/origin/{branch}')
        git('checkout', '-b', branch, f'refs/remotes/origin/{branch}')
        if ancestral(base, 'HEAD') and ancestral(origem, 'HEAD'):
            print(f'PR #{existente["number"]} já contém a versão oficial consultada.')
            return
    else:
        branch = PREFIXO + origem[:12]
        # Se houver conflito com o fork, esta referência ainda permite abrir
        # um rascunho honesto: GitHub mostra o conflito contra a base real.
        remoto = git('ls-remote', '--heads', 'origin', f'refs/heads/{branch}')
        if remoto:
            # Recupera a execução cujo push terminou, mas cuja criação de PR
            # falhou. Reutiliza os commits publicados sem reset nem force.
            git('fetch', 'origin', f'{branch}:refs/remotes/origin/{branch}')
            git('checkout', '-b', branch, f'refs/remotes/origin/{branch}')
        else:
            git('checkout', '-b', branch, origem)
    completo = integrar(base)
    if completo:
        completo = integrar(origem)
    # Push comum: não reescreve a branch, nem tolera uma atualização concorrente.
    git('push', 'origin', f'HEAD:refs/heads/{branch}')
    estado = ('Integração local concluída. Os checks precisam passar antes da sua aprovação.'
              if completo else
              '**BLOQUEADO POR CONFLITO.** A main oficial ou a branch de destino não pôde '
              'ser integrada por completo. Resolva o conflito neste PR e rode os checks '
              'novamente. Um check verde antes dessa resolução não prova a integração.')
    corpo = (f'Traz as melhorias de `melgarafael/DeskcommCRM:main` para `{destino}`.\n\n'
             f'Versão oficial consultada: `{origem}`.\n\n{estado}\n\n'
             'Destino: infraestrutura do fork. Preserve as personalizações ao resolver '
             'conflitos. Este robô não faz merge e não descarta commits. '
             'Aprovação e merge são manuais. O merge pode acionar a publicação/Portainer.\n')
    with tempfile.TemporaryDirectory() as pasta:
        arquivo = Path(pasta) / 'pr.md'
        arquivo.write_text(corpo)
        if existente:
            if not existente['isDraft']:
                gh('pr', 'ready', str(existente['number']), '--repo', repo, '--undo')
            gh('pr', 'edit', str(existente['number']), '--repo', repo, '--body-file', str(arquivo))
        else:
            gh('pr', 'create', '--repo', repo, '--base', destino, '--head', branch, '--draft',
               '--title', f'chore(sync): melhorias oficiais para {destino}',
               '--body-file', str(arquivo))
    print('PR de sincronização preparado; aprovação e merge continuam manuais.')
    if not completo:
        print('::warning::Há conflitos no PR de sincronização. É necessária resolução manual.')


if __name__ == '__main__':
    try:
        sincronizar(os.environ['GITHUB_REPOSITORY'])
    except (subprocess.CalledProcessError, RuntimeError, KeyError) as erro:
        # Não imprime stdout/stderr de processos autenticados nem credenciais.
        raise SystemExit(f'Sincronização não concluída: {type(erro).__name__}. '
                         'Confira permissões, refs e o PR automático existente.') from None

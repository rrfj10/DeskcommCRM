"""Git real em clones descartáveis; apenas a API de PRs é simulada."""
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('sync', Path(__file__).resolve().parents[2] / 'scripts/automation/sync_oficial.py')
SYNC = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SYNC)


def git(pasta, *args):
    return subprocess.check_output(['git', '-C', str(pasta), *args], text=True, stderr=subprocess.PIPE).strip()


class SyncOficialTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.raiz = Path(self.tmp.name)
        self.fonte = self.raiz / 'fonte'
        self.fonte.mkdir()
        git(self.fonte, 'init', '-b', 'main')
        self.identidade(self.fonte)
        self.commit(self.fonte, 'comum', 'inicial')
        self.inicial = git(self.fonte, 'rev-parse', 'HEAD')
        self.remoto = self.raiz / 'fork.git'
        subprocess.check_call(['git', 'clone', '--bare', str(self.fonte), str(self.remoto)], stderr=subprocess.DEVNULL)
        git(self.fonte, 'checkout', '-b', '3f-custom')
        self.commit(self.fonte, 'custom', 'personalizacao')
        git(self.fonte, 'push', str(self.remoto), '3f-custom')
        self.custom = git(self.fonte, 'rev-parse', 'HEAD')
        git(self.fonte, 'checkout', 'main')
        self.clone = 0

    def identidade(self, pasta):
        git(pasta, 'config', 'user.email', 'teste@example.invalid')
        git(pasta, 'config', 'user.name', 'Teste')

    def commit(self, pasta, arquivo, texto):
        (pasta / arquivo).write_text(texto)
        git(pasta, 'add', arquivo)
        git(pasta, 'commit', '-m', texto)

    def executar(self, prs=()):
        self.clone += 1
        pasta = self.raiz / f'run-{self.clone}'
        subprocess.check_call(['git', 'clone', str(self.remoto), str(pasta)], stderr=subprocess.DEVNULL)
        self.identidade(pasta)
        anterior = Path.cwd()
        self.addCleanup(os.chdir, anterior)
        os.chdir(pasta)
        chamadas = []
        def gh(*args):
            chamadas.append(args)
            return json.dumps(prs) if args[1] == 'list' else 'https://github.test/pr/1'
        with patch.object(SYNC, 'gh', side_effect=gh):
            SYNC.sincronizar('fork/teste', oficial=str(self.fonte))
        return pasta, chamadas

    def test_sem_novidade_nao_abre_pr(self):
        _, chamadas = self.executar()
        self.assertEqual(chamadas, [])
        self.assertEqual(git(self.remoto, 'rev-parse', '3f-custom'), self.custom)

    def test_merge_limpo_testa_a_combinacao_e_preserva_destino(self):
        self.commit(self.fonte, 'oficial', 'melhoria')
        oficial = git(self.fonte, 'rev-parse', 'HEAD')
        pasta, chamadas = self.executar()
        self.assertEqual((pasta / 'custom').read_text(), 'personalizacao')
        self.assertEqual((pasta / 'oficial').read_text(), 'melhoria')
        self.assertTrue(SYNC.ancestral(self.custom, 'HEAD'))
        self.assertTrue(SYNC.ancestral(oficial, 'HEAD'))
        self.assertEqual(git(self.remoto, 'rev-parse', '3f-custom'), self.custom)
        self.assertTrue(any(c[:2] == ('pr', 'create') and '--draft' in c for c in chamadas))
        self.assertFalse(any(c[:2] == ('pr', 'merge') for c in chamadas))

    def test_conflito_abre_rascunho_sem_descartar_custom(self):
        git(self.fonte, 'checkout', '3f-custom')
        self.commit(self.fonte, 'comum', 'lado do cliente')
        git(self.fonte, 'push', str(self.remoto), '3f-custom')
        custom = git(self.fonte, 'rev-parse', 'HEAD')
        git(self.fonte, 'checkout', 'main')
        self.commit(self.fonte, 'comum', 'lado oficial')
        pasta, chamadas = self.executar()
        self.assertEqual(git(self.remoto, 'rev-parse', '3f-custom'), custom)
        self.assertEqual(git(pasta, 'status', '--porcelain'), '')
        self.assertFalse(SYNC.ancestral(custom, 'HEAD'))
        self.assertTrue(any(c[:2] == ('pr', 'create') and '--draft' in c for c in chamadas))

    def test_nova_rodada_atualiza_mesmo_pr_sem_reescrever_historico(self):
        self.commit(self.fonte, 'oficial', 'primeira melhoria')
        pasta, _ = self.executar()
        branch = git(pasta, 'branch', '--show-current')
        publicado = git(pasta, 'rev-parse', 'HEAD')
        self.commit(self.fonte, 'segunda', 'segunda melhoria')
        pasta, chamadas = self.executar([{'number': 1, 'headRefName': branch, 'isDraft': True}])
        self.assertTrue(SYNC.ancestral(publicado, 'HEAD'))
        self.assertTrue((pasta / 'custom').exists())
        self.assertTrue((pasta / 'segunda').exists())
        self.assertTrue(any(c[:2] == ('pr', 'edit') for c in chamadas))
        self.assertFalse(any(c[:2] == ('pr', 'create') for c in chamadas))

    def test_pr_atualizado_nao_e_duplicado(self):
        self.commit(self.fonte, 'oficial', 'melhoria')
        pasta, _ = self.executar()
        branch = git(pasta, 'branch', '--show-current')
        _, chamadas = self.executar([{'number': 1, 'headRefName': branch, 'isDraft': True}])
        self.assertEqual([c[:2] for c in chamadas], [('pr', 'list')])

    def test_recupera_push_publicado_sem_pr_sem_reescrever(self):
        self.commit(self.fonte, 'oficial', 'melhoria')
        pasta, _ = self.executar()
        publicado = git(pasta, 'rev-parse', 'HEAD')
        pasta, chamadas = self.executar()  # API não encontrou um PR aberto.
        self.assertEqual(git(pasta, 'rev-parse', 'HEAD'), publicado)
        self.assertTrue(any(c[:2] == ('pr', 'create') for c in chamadas))

    def test_falha_no_push_nao_anuncia_pr_criado(self):
        self.commit(self.fonte, 'oficial', 'melhoria')
        real = SYNC.git
        def sem_push(*args):
            if args[0] == 'push':
                raise subprocess.CalledProcessError(1, ['git', 'push'])
            return real(*args)
        with patch.object(SYNC, 'git', side_effect=sem_push):
            with self.assertRaises(subprocess.CalledProcessError):
                self.executar()
        self.assertEqual(git(self.remoto, 'rev-parse', '3f-custom'), self.custom)


if __name__ == '__main__':
    unittest.main()

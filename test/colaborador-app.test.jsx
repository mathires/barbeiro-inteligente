// @vitest-environment jsdom
// App: quem entra como colaborador cai na area dele (e nao na criacao de barbearia); convite pede a primeira senha.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { criarBanco } from './fakeSupabase.js'

const h = vi.hoisted(() => ({ banco: null, sessao: null }))
vi.mock('../src/lib/supabase.js', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: h.sessao } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: null }),
    },
    from: (t) => h.banco.sb.from(t),
    rpc: (n, a) => h.banco.sb.rpc(n, a),
    channel: (n) => h.banco.sb.channel(n),
    removeChannel: (c) => h.banco.sb.removeChannel(c),
  },
  configurado: true,
}))

import App from '../src/App.jsx'
import { marcarRecuperacao, limparRecuperacao } from '../src/lib/retornoAuth.js'

const VINCULO = { profissional_id: 'p1', profissional_nome: 'Caique', barbearia_id: 'B1', barbearia_nome: 'Poste Vermelho', comissao_pct: 40, ativo: true }
const rpcColab = {
  meus_vinculos: async () => ({ data: [VINCULO], error: null }),
  meus_atendimentos: async () => ({ data: [], error: null }),
  saldos_comissao: async () => ({ data: [], error: null }),
}

beforeEach(() => {
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.location.hash = ''
  limparRecuperacao()
  h.sessao = { user: { id: 'U2', email: 'caique@gmail.com' } }
})
afterEach(cleanup)

describe('App e o acesso do colaborador', () => {
  it('colaborador (sem barbearia propria) abre direto em "Meus recebimentos"', async () => {
    h.banco = criarBanco({ perfis: [{ id: 'U2', nome: 'Caique' }], barbearias: [], repasses: [] }, { rpc: rpcColab })
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Meus recebimentos' })).toBeTruthy()
    expect(screen.queryByText(/Cadastre sua barbearia|Nova barbearia/i)).toBeNull()
  })

  it('dono continua no app do dono mesmo se a funcao de vinculos falhar (banco ainda sem a migracao)', async () => {
    h.banco = criarBanco({ perfis: [{ id: 'U1', nome: 'Adriano' }], barbearias: [{ id: 'B1', nome: 'Poste', bairro: 'Tijuca', criado_em: '2026-01-01' }] })
    render(<App />)
    expect(await screen.findByRole('navigation', { name: 'Menu principal' }, { timeout: 3000 })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Meus recebimentos' })).toBeNull()
  })

  it('link de convite: pede para criar a senha antes de entrar', async () => {
    marcarRecuperacao('convite')
    h.banco = criarBanco({ perfis: [{ id: 'U2', nome: 'Caique' }], barbearias: [] }, { rpc: rpcColab })
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Bem-vindo! Crie sua senha' })).toBeTruthy()
    expect(screen.getByText('caique@gmail.com')).toBeTruthy()
  })
})

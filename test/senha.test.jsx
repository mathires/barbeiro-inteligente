// @vitest-environment jsdom
// Troca de senha: "Esqueci minha senha" no login, tela de nova senha aberta pelo link do e-mail e "Alterar senha" no menu.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { criarBanco } from './fakeSupabase.js'

const h = vi.hoisted(() => ({
  sb: null,
  sessao: null,
  ouvinte: null,
  auth: {},
}))
vi.mock('../src/lib/supabase.js', () => ({
  supabase: {
    auth: {
      getSession: (...a) => h.auth.getSession(...a),
      onAuthStateChange: (f) => { h.ouvinte = f; return { data: { subscription: { unsubscribe() {} } } } },
      signInWithPassword: (...a) => h.auth.signInWithPassword(...a),
      signOut: (...a) => h.auth.signOut(...a),
      resetPasswordForEmail: (...a) => h.auth.resetPasswordForEmail(...a),
      updateUser: (...a) => h.auth.updateUser(...a),
    },
    from: (t) => h.sb.from(t),
    rpc: () => Promise.resolve({ data: null, error: null }),
    channel: (n) => h.sb.channel(n),
    removeChannel: (c) => h.sb.removeChannel(c),
  },
  configurado: true,
}))

import { lerRetornoAuth, mensagemErroLink, marcarRecuperacao, emRecuperacao, limparRecuperacao } from '../src/lib/retornoAuth.js'
import { validarNovaSenha, mensagemErroAuth } from '../src/lib/senha.js'
import Login from '../src/pages/Login.jsx'
import ModalAlterarSenha from '../src/components/ModalAlterarSenha.jsx'
import App from '../src/App.jsx'

const SESSAO = { user: { id: 'U1', email: 'dono@exemplo.com' } }

beforeEach(() => {
  h.sb = criarBanco({ perfis: [{ id: 'U1', nome: 'Dono' }], barbearias: [] }).sb
  h.sessao = null
  h.ouvinte = null
  h.auth = {
    getSession: vi.fn(async () => ({ data: { session: h.sessao } })),
    signInWithPassword: vi.fn(async () => ({ data: {}, error: null })),
    signOut: vi.fn(async () => { h.sessao = null; h.ouvinte?.('SIGNED_OUT', null); return { error: null } }),
    resetPasswordForEmail: vi.fn(async () => ({ data: {}, error: null })),
    updateUser: vi.fn(async () => ({ data: {}, error: null })),
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.location.hash = ''
  limparRecuperacao()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('regras (lib)', () => {
  it('reconhece o retorno do link de redefinicao, o link com erro e as rotas normais', () => {
    expect(lerRetornoAuth('#access_token=abc&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery')).toEqual({ tipo: 'recuperacao' })
    expect(lerRetornoAuth('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')).toEqual({ tipo: 'erro', codigo: 'otp_expired' })
    expect(lerRetornoAuth('#access_token=abc&type=signup')).toBeNull()
    expect(lerRetornoAuth('#/agenda')).toBeNull()
    expect(lerRetornoAuth('#/agendar/poste-vermelho')).toBeNull()
    expect(lerRetornoAuth('')).toBeNull()
    expect(mensagemErroLink('otp_expired')).toMatch(/expirou/)
  })

  it('valida a nova senha antes de chamar o Supabase', () => {
    expect(validarNovaSenha({ nova: '1234567', confirmacao: '1234567' })).toMatch(/8 caracteres/)
    expect(validarNovaSenha({ nova: 'senhaboa1', confirmacao: 'senhaboa2' })).toMatch(/não confere/)
    expect(validarNovaSenha({ nova: 'senhaboa1', confirmacao: 'senhaboa1' })).toBe('')
    expect(validarNovaSenha({ pedirAtual: true, atual: '', nova: 'senhaboa1', confirmacao: 'senhaboa1' })).toMatch(/senha atual/)
    expect(validarNovaSenha({ pedirAtual: true, atual: 'senhaboa1', nova: 'senhaboa1', confirmacao: 'senhaboa1' })).toMatch(/diferente/)
  })

  it('traduz os erros do Supabase sem expor a mensagem tecnica', () => {
    expect(mensagemErroAuth({ code: 'same_password' })).toMatch(/diferente/)
    expect(mensagemErroAuth({ code: 'weak_password' })).toMatch(/fraca/)
    expect(mensagemErroAuth({ code: 'over_email_send_rate_limit' })).toMatch(/Aguarde/)
    expect(mensagemErroAuth({ code: 'reauthentication_needed' })).toMatch(/entre de novo/)
    expect(mensagemErroAuth({ message: 'boom' })).toMatch(/Tente novamente/)
  })

  it('o aviso de redefinicao em andamento sobrevive a um recarregamento (sessionStorage)', () => {
    expect(emRecuperacao()).toBe(false)
    marcarRecuperacao()
    expect(emRecuperacao()).toBe(true)
    limparRecuperacao()
    expect(emRecuperacao()).toBe(false)
  })
})

describe('login: esqueci minha senha', () => {
  it('envia o link de redefinicao com retorno para o proprio app e mostra a confirmacao', async () => {
    const u = userEvent.setup()
    render(<Login />)
    await u.click(screen.getByRole('button', { name: 'Esqueci minha senha' }))
    expect(screen.getByRole('heading', { name: 'Redefinir senha' })).toBeTruthy()
    await u.type(screen.getByLabelText('E-mail'), ' dono@exemplo.com ')
    await u.click(screen.getByRole('button', { name: 'Enviar link' }))
    expect(h.auth.resetPasswordForEmail).toHaveBeenCalledWith('dono@exemplo.com', { redirectTo: `${window.location.origin}${window.location.pathname}` })
    expect(await screen.findByRole('heading', { name: 'Confira seu e-mail' })).toBeTruthy()
    await u.click(screen.getByRole('button', { name: 'Voltar para o login' }))
    expect(screen.getByRole('heading', { name: 'Entrar na barbearia' })).toBeTruthy()
  })

  it('pede um e-mail valido e nao chama o Supabase', async () => {
    const u = userEvent.setup()
    render(<Login />)
    await u.click(screen.getByRole('button', { name: 'Esqueci minha senha' }))
    await u.type(screen.getByLabelText('E-mail'), 'dono')
    await u.click(screen.getByRole('button', { name: 'Enviar link' }))
    expect(screen.getByRole('alert').textContent).toMatch(/e-mail/)
    expect(h.auth.resetPasswordForEmail).not.toHaveBeenCalled()
  })

  it('responde igual exista ou nao o e-mail (nao revela quem tem conta)', async () => {
    h.auth.resetPasswordForEmail.mockResolvedValueOnce({ data: null, error: { code: 'user_not_found', message: 'User not found' } })
    const u = userEvent.setup()
    render(<Login />)
    await u.click(screen.getByRole('button', { name: 'Esqueci minha senha' }))
    await u.type(screen.getByLabelText('E-mail'), 'outro@exemplo.com')
    await u.click(screen.getByRole('button', { name: 'Enviar link' }))
    expect(await screen.findByRole('heading', { name: 'Confira seu e-mail' })).toBeTruthy()
  })

  it('avisa quando passou do limite de envios', async () => {
    h.auth.resetPasswordForEmail.mockResolvedValueOnce({ data: null, error: { code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' } })
    const u = userEvent.setup()
    render(<Login />)
    await u.click(screen.getByRole('button', { name: 'Esqueci minha senha' }))
    await u.type(screen.getByLabelText('E-mail'), 'dono@exemplo.com')
    await u.click(screen.getByRole('button', { name: 'Enviar link' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Aguarde/)
  })

  it('link expirado abre direto o pedido de novo link, com o aviso', () => {
    render(<Login aviso={mensagemErroLink('otp_expired')} />)
    expect(screen.getByRole('heading', { name: 'Redefinir senha' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/expirou/)
  })
})

describe('link do e-mail: tela de nova senha', () => {
  it('ao abrir o link, mostra a tela de nova senha antes do app e so segue depois de salvar', async () => {
    h.sessao = SESSAO
    const u = userEvent.setup()
    render(<App />)
    await act(async () => { h.ouvinte('PASSWORD_RECOVERY', SESSAO) })
    expect(await screen.findByRole('heading', { name: 'Criar nova senha' })).toBeTruthy()
    expect(screen.getByText('dono@exemplo.com')).toBeTruthy()
    expect(screen.queryByLabelText('Senha atual')).toBeNull() // quem veio pelo link nao sabe a senha antiga

    await u.type(screen.getByLabelText('Nova senha'), 'novasenha1')
    await u.type(screen.getByLabelText('Confirmar nova senha'), 'outrasenha')
    await u.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    expect(screen.getByRole('alert').textContent).toMatch(/não confere/)
    expect(h.auth.updateUser).not.toHaveBeenCalled()

    await u.clear(screen.getByLabelText('Confirmar nova senha'))
    await u.type(screen.getByLabelText('Confirmar nova senha'), 'novasenha1')
    await u.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    expect(h.auth.updateUser).toHaveBeenCalledWith({ password: 'novasenha1' })
    expect(await screen.findByRole('heading', { name: 'Senha alterada' })).toBeTruthy()

    await u.click(screen.getByRole('button', { name: 'Continuar para o app' }))
    expect(emRecuperacao()).toBe(false)
    // sem barbearia cadastrada, o app segue para o primeiro acesso
    expect(await screen.findByRole('button', { name: /Criar barbearia/ })).toBeTruthy()
  })

  it('recarregar a pagina no meio da redefinicao continua na tela de nova senha', async () => {
    h.sessao = SESSAO
    marcarRecuperacao()
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Criar nova senha' })).toBeTruthy()
  })

  it('mostra o erro do Supabase (ex.: senha igual a anterior) e nao avanca', async () => {
    h.sessao = SESSAO
    marcarRecuperacao()
    h.auth.updateUser.mockResolvedValueOnce({ data: null, error: { code: 'same_password', message: 'New password should be different from the old password.' } })
    const u = userEvent.setup()
    render(<App />)
    await u.type(await screen.findByLabelText('Nova senha'), 'novasenha1')
    await u.type(screen.getByLabelText('Confirmar nova senha'), 'novasenha1')
    await u.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/diferente/)
    expect(screen.getByRole('heading', { name: 'Criar nova senha' })).toBeTruthy()
  })

  it('"Cancelar e sair" encerra a sessao do link e volta ao login', async () => {
    h.sessao = SESSAO
    marcarRecuperacao()
    const u = userEvent.setup()
    render(<App />)
    await u.click(await screen.findByRole('button', { name: 'Cancelar e sair' }))
    expect(h.auth.signOut).toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Entrar na barbearia' })).toBeTruthy()
    expect(emRecuperacao()).toBe(false)
  })
})

describe('menu: alterar senha', () => {
  it('confere a senha atual antes de trocar; senha atual errada nao troca', async () => {
    h.sessao = SESSAO
    h.auth.signInWithPassword.mockResolvedValueOnce({ data: null, error: { code: 'invalid_credentials', message: 'Invalid login credentials' } })
    const u = userEvent.setup()
    render(<ModalAlterarSenha onFechar={() => {}} />)
    await u.type(screen.getByLabelText('Senha atual'), 'errada123')
    await u.type(screen.getByLabelText('Nova senha'), 'novasenha1')
    await u.type(screen.getByLabelText('Confirmar nova senha'), 'novasenha1')
    await u.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Senha atual incorreta.')
    expect(h.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'dono@exemplo.com', password: 'errada123' })
    expect(h.auth.updateUser).not.toHaveBeenCalled()
  })

  it('com a senha atual certa, grava a nova e confirma', async () => {
    h.sessao = SESSAO
    const onFechar = vi.fn()
    const u = userEvent.setup()
    render(<ModalAlterarSenha onFechar={onFechar} />)
    await u.type(screen.getByLabelText('Senha atual'), 'antiga123')
    await u.type(screen.getByLabelText('Nova senha'), 'novasenha1')
    await u.type(screen.getByLabelText('Confirmar nova senha'), 'novasenha1')
    await u.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    await waitFor(() => expect(h.auth.updateUser).toHaveBeenCalledWith({ password: 'novasenha1' }))
    expect((await screen.findByRole('status')).textContent).toMatch(/Senha alterada/)
    await u.click(screen.getByText('Fechar', { selector: 'button' }))
    expect(onFechar).toHaveBeenCalled()
  })

  it('logo apos um link de redefinicao nao pede a senha atual (a pessoa nao sabe a antiga)', () => {
    marcarRecuperacao()
    render(<ModalAlterarSenha onFechar={() => {}} />)
    expect(screen.queryByLabelText('Senha atual')).toBeNull()
    expect(screen.getByLabelText('Nova senha')).toBeTruthy()
  })
})

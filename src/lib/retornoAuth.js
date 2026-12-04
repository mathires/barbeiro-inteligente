/*
 * Retorno dos links de e-mail do Supabase (redefinicao de senha).
 *
 * O link do e-mail volta para o app com os dados no "#" do endereco (#access_token=...&type=recovery),
 * o mesmo lugar que o app usa para as rotas (#/agenda). O Supabase le esse "#", cria a sessao e limpa o endereco.
 * Por isso o endereco e lido UMA vez, ao carregar este modulo, antes de o Supabase limpar o "#".
 * (src/lib/supabase.js importa este arquivo primeiro justamente para garantir essa ordem.)
 *
 * O aviso "estou redefinindo a senha" fica no sessionStorage ate a senha nova ser salva:
 * se a pessoa recarregar a pagina no meio do caminho, a tela de nova senha continua aparecendo.
 */
const CHAVE = 'bi-recuperacao-senha'

export function lerRetornoAuth(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#\/?/, ''))
  if (p.get('error_code') || p.get('error') || p.get('error_description')) {
    return { tipo: 'erro', codigo: p.get('error_code') || p.get('error') }
  }
  if (p.get('access_token') && p.get('type') === 'recovery') return { tipo: 'recuperacao' }
  // Convite do dono para o barbeiro (Profissionais > Dar acesso): a conta nasce sem senha, entao pede uma
  if (p.get('access_token') && p.get('type') === 'invite') return { tipo: 'convite' }
  return null
}

export function marcarRecuperacao(tipo = 'senha') {
  try { sessionStorage.setItem(CHAVE, tipo === 'convite' ? 'convite' : '1') } catch { /* sem armazenamento: vale so o evento do Supabase */ }
}
export function limparRecuperacao() {
  try { sessionStorage.removeItem(CHAVE) } catch { /* nada a limpar */ }
}
export function emRecuperacao() {
  try { return ['1', 'convite'].includes(sessionStorage.getItem(CHAVE)) } catch { return false }
}
// Chegou por convite (criar a primeira senha) e nao por "esqueci minha senha"
export function emConvite() {
  try { return sessionStorage.getItem(CHAVE) === 'convite' } catch { return false }
}

export function mensagemErroLink(codigo) {
  return codigo === 'otp_expired'
    ? 'Este link expirou ou já foi usado. Se for um convite, peça um novo ao dono da barbearia; se for redefinição de senha, peça um novo abaixo.'
    : 'Não foi possível validar o link do e-mail. Peça um novo abaixo.'
}

// Endereco para onde o link do e-mail volta: a raiz do app (precisa estar em "Redirect URLs" no Supabase)
export function enderecoRetorno() {
  return `${window.location.origin}${window.location.pathname}`
}

// Capturado no carregamento, antes de o cliente do Supabase ler e limpar o endereco
export const retornoInicial = typeof window === 'undefined' ? null : lerRetornoAuth(window.location.hash)
if (retornoInicial?.tipo === 'recuperacao') marcarRecuperacao()
if (retornoInicial?.tipo === 'convite') marcarRecuperacao('convite')

// Regras e mensagens da troca de senha (usadas na tela de nova senha e no "Alterar senha" do menu)
export const SENHA_MIN = 8

export function validarNovaSenha({ atual, nova, confirmacao, pedirAtual = false }) {
  if (pedirAtual && !atual) return 'Informe a senha atual.'
  if (!nova || nova.length < SENHA_MIN) return `A nova senha precisa ter pelo menos ${SENHA_MIN} caracteres.`
  if (nova !== confirmacao) return 'A confirmação não confere com a nova senha.'
  if (pedirAtual && atual === nova) return 'A nova senha precisa ser diferente da atual.'
  return ''
}

// Traduz os erros do Supabase Auth para mensagens claras (sem revelar detalhes internos)
export function mensagemErroAuth(error) {
  const c = error?.code || ''
  const m = (error?.message || '').toLowerCase()
  if (c === 'same_password' || m.includes('different from the old')) return 'A nova senha precisa ser diferente da atual.'
  if (c === 'weak_password' || m.includes('weak')) return 'Senha fraca. Use pelo menos 8 caracteres, misturando letras e números.'
  if (c === 'reauthentication_needed') return 'Por segurança, saia e entre de novo antes de trocar a senha.'
  if (c.startsWith('over_') || m.includes('rate limit')) return 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.'
  if (c === 'session_not_found' || c === 'session_expired' || m.includes('session')) return 'Sua sessão expirou. Peça um novo link de redefinição.'
  return 'Não foi possível concluir agora. Tente novamente.'
}

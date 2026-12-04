// Regras do acesso do colaborador (barbeiro), sem React, faceis de testar.
//
// Logica economica usada em todo o app (dono e colaborador olham a MESMA conta):
//  - Comissao nasce quando o atendimento e CONCLUIDO: valor x % congelada no atendimento
//    (agendamentos.comissao_pct). Mudar a % do barbeiro depois nao reescreve o passado.
//  - Repasse e o pagamento dessa comissao. Tem competencia (mes do trabalho) e data (dia do pagamento).
//  - Saldo a receber = comissoes de todos os concluidos - todos os repasses (funcao saldos_comissao no banco).
import { somarMeses, inicioDoMes, nomeDoMesISO } from './formato.js'
import { mensagemDeErro } from './campos.js'

const arred = (n) => Math.round(n * 100) / 100
const soma = (lista, f) => lista.reduce((s, x) => s + Number(f(x) || 0), 0)

// % do atendimento (congelada) ou, se ainda nao houver, a % atual do profissional
export const pctDoAtendimento = (a, pctAtual = 0) => Number(a.comissao_pct ?? pctAtual ?? 0)
export const comissaoDoAtendimento = (a, pctAtual) => (Number(a.valor) * pctDoAtendimento(a, pctAtual)) / 100

// Resumo do mes para a tela "Meus recebimentos"
//  atendimentos: linhas de meus_atendimentos() do mes (ja sem cancelados)
//  repasses: repasses do profissional (qualquer mes)
export function resumoRecebimentos({ atendimentos = [], repasses = [], mes, agora = new Date() }) {
  const concluidos = atendimentos.filter((a) => a.status === 'concluido')
  const previstos = atendimentos.filter((a) => ['aguardando', 'confirmado', 'em_atendimento'].includes(a.status) && new Date(a.inicio) >= agora)
  const doMes = repasses.filter((r) => r.competencia === mes).sort((a, b) => b.data.localeCompare(a.data))
  const comissaoMes = arred(soma(concluidos, (a) => comissaoDoAtendimento(a)))
  const repassadoMes = arred(soma(doMes, (r) => r.valor))
  return {
    concluidos,
    faturamento: arred(soma(concluidos, (a) => a.valor)),
    comissaoMes,
    repassadoMes,
    pendenteMes: arred(comissaoMes - repassadoMes),
    repassesMes: doMes,
    previstos: previstos.length,
    comissaoPrevista: arred(soma(previstos, (a) => comissaoDoAtendimento(a))),
    faltas: atendimentos.filter((a) => a.status === 'faltou').length,
  }
}

// Despesas privadas do colaborador. "Natureza" separa o que e custo do trabalho (profissional)
// do que e gasto pessoal: e o que interessa para MEI/IR e para saber quanto o trabalho rende de fato.
export const NATUREZAS = [
  { valor: 'profissional', rotulo: 'Do trabalho' },
  { valor: 'pessoal', rotulo: 'Pessoal' },
]
export const rotuloNatureza = (v) => NATUREZAS.find((n) => n.valor === v)?.rotulo ?? v

export const CATEGORIAS_COLABORADOR = [
  { valor: 'Impostos (DAS/MEI)', natureza: 'profissional' },
  { valor: 'Material e ferramentas', natureza: 'profissional' },
  { valor: 'Produtos', natureza: 'profissional' },
  { valor: 'Aluguel de cadeira', natureza: 'profissional' },
  { valor: 'Cursos e capacitação', natureza: 'profissional' },
  { valor: 'Transporte', natureza: 'profissional' },
  { valor: 'Celular e internet', natureza: 'profissional' },
  { valor: 'Alimentação', natureza: 'pessoal' },
  { valor: 'Moradia', natureza: 'pessoal' },
  { valor: 'Saúde', natureza: 'pessoal' },
  { valor: 'Lazer', natureza: 'pessoal' },
  { valor: 'Outros', natureza: 'pessoal' },
]
export const naturezaSugerida = (categoria) => CATEGORIAS_COLABORADOR.find((c) => c.valor === categoria)?.natureza ?? 'pessoal'

// recebidoNoMes: repasses PAGOS no mes (data), visao de caixa do proprio barbeiro
export function resumoDespesasColaborador(despesas = [], recebidoNoMes = 0) {
  const total = arred(soma(despesas, (d) => d.valor))
  const trabalho = arred(soma(despesas.filter((d) => d.natureza === 'profissional'), (d) => d.valor))
  const mapa = new Map()
  despesas.forEach((d) => mapa.set(d.categoria, (mapa.get(d.categoria) ?? 0) + Number(d.valor)))
  const categorias = [...mapa.entries()].map(([nome, v]) => ({ nome, valor: arred(v) })).sort((a, b) => b.valor - a.valor)
  return {
    total, trabalho, pessoal: arred(total - trabalho), categorias,
    recebido: arred(recebidoNoMes),
    liquidoTrabalho: arred(recebidoNoMes - trabalho), // quanto o trabalho rendeu depois dos custos dele
    sobra: arred(recebidoNoMes - total),
  }
}

export const recebidoEm = (repasses, mes) => arred(soma(repasses.filter((r) => r.data >= mes && r.data < somarMeses(mes, 1)), (r) => r.valor))

// Meses oferecidos como competencia do repasse (o atual e os anteriores)
export function competenciasRecentes(hojeISO, quantos = 6) {
  const atual = inicioDoMes(hojeISO)
  return Array.from({ length: quantos }, (_, i) => {
    const m = somarMeses(atual, -i)
    return { valor: m, rotulo: nomeDoMesISO(m) }
  })
}

// Mensagem pronta para o dono mandar pelo WhatsApp
export function textoConvite({ barbearia, nome, link }) {
  const primeiro = String(nome || '').trim().split(/\s+/)[0]
  return `Olá${primeiro ? `, ${primeiro}` : ''}! Liberei seu acesso ao Barbeiro Inteligente da ${barbearia}. `
    + `Por ele você acompanha seus atendimentos, comissões e repasses, e pode anotar suas despesas (só você vê). `
    + `Abra este link no celular e crie sua senha: ${link}`
}
export const linkWhatsApp = (texto) => `https://wa.me/?text=${encodeURIComponent(texto)}`

// Chama a Edge Function e devolve { ok, novo, link, mensagem }
export async function convidarColaborador(sb, { profissionalId, email, retorno }) {
  try {
    const { data, error } = await sb.functions.invoke('convidar-colaborador', {
      body: { profissional_id: profissionalId, email, retorno },
    })
    if (!error) return { ok: true, novo: Boolean(data?.novo), link: data?.link ?? null, email: data?.email ?? email }
    let mensagem = 'Não foi possível liberar o acesso agora. Tente de novo.'
    try { const corpo = await error.context?.json?.(); if (corpo?.mensagem) mensagem = corpo.mensagem } catch { /* sem corpo */ }
    return { ok: false, mensagem }
  } catch {
    return { ok: false, mensagem: 'Sem conexão. Confira a internet e tente de novo.' }
  }
}

export async function removerAcesso(sb, { barbeariaId, profissional }) {
  const { error } = await sb.from('profissionais').update({ usuario_id: null, acesso_email: null })
    .eq('id', profissional.id).eq('barbearia_id', barbeariaId)
  return error ? mensagemDeErro(error, 'remover o acesso') : null
}

export async function registrarRepasse(sb, { barbeariaId, profissionalId, competencia, data, valor, forma, observacao }) {
  if (!(Number(valor) > 0)) return 'O valor do repasse deve ser maior que zero.'
  const { error } = await sb.rpc('registrar_repasse', {
    p_barbearia: barbeariaId, p_profissional: profissionalId, p_competencia: competencia,
    p_data: data, p_valor: valor, p_forma: forma, p_observacao: observacao ?? null,
  })
  return error ? mensagemDeErro(error, 'registrar o repasse') : null
}

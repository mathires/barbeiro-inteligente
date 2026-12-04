// Testes do agente de IA do WhatsApp (supabase/functions/whatsapp-webhook).
// Banco, IA e WhatsApp sao falsos: nada sai da maquina.
import { describe, it, expect, vi } from 'vitest'
import { criarHandler, RESPOSTA_MIDIA, LIMITE_POR_HORA } from '../supabase/functions/whatsapp-webhook/handler.js'
import { assinaturaValida, lerWebhook, limparParaWhatsApp, telefoneDoWaId } from '../supabase/functions/whatsapp-webhook/whatsapp.js'
import { executarFerramenta, montarInstrucoes, rodarAgente, RESPOSTA_RESERVA, MAX_PASSOS } from '../supabase/functions/whatsapp-webhook/agente.js'
import { criarGemini, paraConteudosGemini, paraSchemaGemini, ErroIA } from '../supabase/functions/whatsapp-webhook/gemini.js'
import { ErroBanco } from '../supabase/functions/whatsapp-webhook/banco.js'

const SEGREDO = 'segredo-do-app'
const NUMERO_ID = '1234567890'
const BARB = 'b0000000-0000-4000-8000-000000000001'
const CORTE = 'a0000000-0000-4000-8000-000000000001'
const ADRIANO = 'c0000000-0000-4000-8000-000000000001'
const CAIQUE = 'c0000000-0000-4000-8000-000000000002'
const AG = 'd0000000-0000-4000-8000-000000000001'
// sexta 04/12/2026 12:00 em Brasilia
const AGORA = new Date('2026-12-04T15:00:00Z')

const PUBLICO = {
  nome: 'Barber Club', bairro: 'Curicica', fuso: 'America/Sao_Paulo', abertura: '09:00', fechamento: '20:00',
  horarios: { 0: { abre: '09:00', fecha: '13:00' }, 6: { abre: '09:00', fecha: '14:00' } },
  passo_min: 30, dias_atendimento: [0, 1, 2, 3, 4, 5, 6], antecedencia_min: 60, cancelamento_ate_min: 120, janela_dias: 30,
  servicos: [{ id: CORTE, nome: 'Corte', descricao: null, duracao_min: 30, preco: 40 }],
  profissionais: [{ id: ADRIANO, nome: 'Adriano' }, { id: CAIQUE, nome: 'Caique' }],
}
const CONFIG = {
  barbearia_id: BARB, ativo: true, wa_phone_number_id: NUMERO_ID, nome_atendente: 'assistente virtual',
  informacoes: 'Aceitamos Pix, cartão e dinheiro.', pausa_humano_min: 180,
  barbearias: { id: BARB, nome: 'Barber Club', slug: 'barber-club', endereco: 'Rua A, 10', bairro: 'Curicica', cidade: 'Rio de Janeiro', agendamento_online: true },
}

// ---------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------
function bancoFalso({ config = CONFIG, rpc = {} } = {}) {
  let seq = 0
  const conversas = []
  const mensagens = []
  const chamadas = []
  const pausas = []
  const respostasRpc = {
    publico_barbearia: () => PUBLICO,
    robo_contexto_cliente: () => ({ nome: null, agendamentos: [] }),
    publico_ocupacao: () => [],
    limpar_mensagens_whatsapp: () => 0,
    ...rpc,
  }
  return {
    conversas, mensagens, chamadas, pausas,
    async configPorNumero(id) { return config && id === config.wa_phone_number_id ? config : null },
    async abrirConversa(barbeariaId, waId, telefone, nome) {
      let c = conversas.find((x) => x.barbearia_id === barbeariaId && x.wa_id === waId)
      if (!c) { c = { id: `conv-${++seq}`, barbearia_id: barbeariaId, wa_id: waId, humano_ate: null }; conversas.push(c) }
      Object.assign(c, { telefone, ...(nome ? { nome_perfil: nome } : {}) })
      return { ...c }
    },
    async conversa(barbeariaId, waId) { const c = conversas.find((x) => x.barbearia_id === barbeariaId && x.wa_id === waId); return c ? { ...c } : null },
    async pausarRobo(barbeariaId, conversaId, ate, motivo) {
      pausas.push({ conversaId, ate, motivo })
      Object.assign(conversas.find((c) => c.id === conversaId), { humano_ate: ate.toISOString(), motivo_humano: motivo })
    },
    async gravarMensagem({ conversaId, wamid, autor, texto }) {
      if (wamid && mensagens.some((m) => m.wamid === wamid)) return null
      const m = { id: ++seq, conversa_id: conversaId, wamid, autor, texto, criado_em: new Date().toISOString() }
      mensagens.push(m)
      return m
    },
    async mensagemExiste(wamid) { return mensagens.some((m) => m.wamid === wamid) },
    async historico(barbeariaId, conversaId) { return mensagens.filter((m) => m.conversa_id === conversaId) },
    async contarDoCliente(barbeariaId, conversaId) { return mensagens.filter((m) => m.conversa_id === conversaId && m.autor === 'cliente').length },
    async rpc(nome, args) {
      chamadas.push({ nome, args })
      const r = respostasRpc[nome]
      if (!r) throw new Error(`rpc inesperada ${nome}`)
      return r(args)
    },
  }
}

function whatsappFalso() {
  const enviadas = []
  return { enviadas, async enviarTexto(numeroId, para, texto) { enviadas.push({ numeroId, para, texto }); return `wamid.robo.${enviadas.length}` } }
}

// IA roteirizada: cada item e uma resposta { texto } ou { chamadas: [...] }
function llmRoteiro(roteiro) {
  const pedidos = []
  return {
    pedidos,
    async gerar(p) {
      pedidos.push(structuredClone({ turnos: p.turnos, instrucoes: p.instrucoes }))
      const r = roteiro.shift()
      if (!r) throw new Error('roteiro acabou')
      if (r instanceof Error) throw r
      return { texto: r.texto ?? '', chamadas: r.chamadas ?? [], bruto: { role: 'model', parts: [{ text: 'cru' }] } }
    },
  }
}

const hmac = async (corpo) => {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(SEGREDO), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return 'sha256=' + [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(corpo)))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const payloadTexto = (texto, { id = 'wamid.c1', de = '5521988887777', nome = 'Joao' } = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: NUMERO_ID }, contacts: [{ wa_id: de, profile: { name: nome } }], messages: [{ from: de, id, type: 'text', text: { body: texto } }] } }] }],
})

async function postar(handler, payload, { assinar = true } = {}) {
  const corpo = JSON.stringify(payload)
  const headers = { 'content-type': 'application/json' }
  if (assinar) headers['x-hub-signature-256'] = await hmac(corpo)
  return handler(new Request('https://fn.local/whatsapp-webhook', { method: 'POST', headers, body: corpo }))
}

function montar({ banco = bancoFalso(), llm = llmRoteiro([{ texto: 'Olá!' }]), env = {}, ...resto } = {}) {
  const whatsapp = whatsappFalso()
  const tarefas = []
  const handler = criarHandler({
    env: { META_APP_SECRET: SEGREDO, WHATSAPP_VERIFY_TOKEN: 'verifica', AGRUPAR_MS: '0', ...env },
    fetch: () => { throw new Error('rede proibida no teste') },
    agora: () => AGORA,
    aoFundo: (p) => tarefas.push(p),
    sorte: () => 1,
    deps: { banco, llm, whatsapp },
    ...resto,
  })
  return { handler, banco, llm, whatsapp, fim: () => Promise.all(tarefas) }
}

// ---------------------------------------------------------------------
describe('telefone do WhatsApp', () => {
  it('normaliza celular brasileiro, inclusive conta antiga sem o nono dígito', () => {
    expect(telefoneDoWaId('5521988887777')).toBe('21988887777')
    expect(telefoneDoWaId('552188887777')).toBe('21988887777')
    expect(telefoneDoWaId('+55 (21) 98888-7777')).toBe('21988887777')
  })
  it('recusa fixo e número estrangeiro', () => {
    expect(telefoneDoWaId('552133334444')).toBeNull()
    expect(telefoneDoWaId('14155550100')).toBeNull()
    expect(telefoneDoWaId(undefined)).toBeNull()
  })
})

describe('assinatura e leitura do webhook', () => {
  it('confere a assinatura HMAC da Meta', async () => {
    const corpo = '{"a":1}'
    expect(await assinaturaValida(corpo, await hmac(corpo), SEGREDO)).toBe(true)
    expect(await assinaturaValida(corpo + ' ', await hmac(corpo), SEGREDO)).toBe(false)
    expect(await assinaturaValida(corpo, null, SEGREDO)).toBe(false)
    expect(await assinaturaValida(corpo, 'sha256=abc', '')).toBe(false)
  })
  it('separa mensagens de clientes e ecos do dono (coexistência)', () => {
    const { recebidas, ecos } = lerWebhook({
      entry: [{ changes: [
        payloadTexto('oi').entry[0].changes[0],
        { field: 'smb_message_echoes', value: { metadata: { phone_number_id: NUMERO_ID }, message_echoes: [{ from: '552130000000', to: '5521988887777', id: 'wamid.eco', type: 'text', text: { body: 'Fala, João!' } }] } },
        { field: 'messages', value: { metadata: { phone_number_id: NUMERO_ID }, statuses: [{ id: 'x', status: 'read' }] } },
      ] }],
    })
    expect(recebidas).toEqual([expect.objectContaining({ numeroId: NUMERO_ID, waId: '5521988887777', nome: 'Joao', wamid: 'wamid.c1' })])
    expect(ecos).toEqual([{ numeroId: NUMERO_ID, waId: '5521988887777', wamid: 'wamid.eco', texto: 'Fala, João!' }])
  })
  it('limpa Markdown que o WhatsApp não mostra', () => {
    expect(limparParaWhatsApp('## Oi\n**sábado** [site](https://x.com)')).toBe('Oi\n*sábado* site: https://x.com')
  })
})

describe('handler HTTP', () => {
  it('responde a verificação do webhook só com o token certo', async () => {
    const { handler } = montar()
    const ok = await handler(new Request('https://fn.local/?hub.mode=subscribe&hub.verify_token=verifica&hub.challenge=42'))
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('42')
    expect((await handler(new Request('https://fn.local/?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=42'))).status).toBe(403)
  })
  it('recusa POST sem assinatura válida e falha fechado sem o segredo', async () => {
    const { handler } = montar()
    expect((await postar(handler, payloadTexto('oi'), { assinar: false })).status).toBe(401)
    const semSegredo = montar({ env: { META_APP_SECRET: '' } })
    expect((await postar(semSegredo.handler, payloadTexto('oi'))).status).toBe(503)
  })
})

describe('atendimento', () => {
  it('responde dúvida simples e grava a conversa', async () => {
    const t = montar({ llm: llmRoteiro([{ texto: 'Oi! Sou o assistente virtual da Barber Club. O corte é **R$ 40**.' }]) })
    const r = await postar(t.handler, payloadTexto('quanto é o corte?'))
    expect(r.status).toBe(200)
    await t.fim()
    expect(t.whatsapp.enviadas).toEqual([{ numeroId: NUMERO_ID, para: '5521988887777', texto: 'Oi! Sou o assistente virtual da Barber Club. O corte é *R$ 40*.' }])
    expect(t.banco.mensagens.map((m) => m.autor)).toEqual(['cliente', 'robo'])
    expect(t.banco.conversas[0]).toMatchObject({ telefone: '21988887777', nome_perfil: 'Joao' })
    // a IA recebeu as regras da barbearia
    const { instrucoes, turnos } = t.llm.pedidos[0]
    expect(instrucoes).toContain('Aceitamos Pix')
    expect(instrucoes).toContain(`Corte | R$ 40,00 | 30 min | id ${CORTE}`)
    expect(instrucoes).toContain('hoje: 04/12/2026 (2026-12-04)')
    expect(turnos).toEqual([{ papel: 'cliente', texto: 'quanto é o corte?' }])
  })

  it('agenda pela conversa usando o telefone de quem escreveu (não um digitado)', async () => {
    const banco = bancoFalso({
      rpc: {
        publico_ocupacao: () => [{ profissional_id: ADRIANO, inicio: '2026-12-05T13:00:00Z', fim: '2026-12-05T13:30:00Z' }],
        publico_agendar: (a) => ({ id: AG, inicio: a.p_inicio, fim: a.p_inicio, profissional: 'Caique', servico: 'Corte', preco: 40, cancelar_ate: '2026-12-05T11:00:00Z' }),
      },
    })
    const llm = llmRoteiro([
      { chamadas: [{ nome: 'ver_horarios_livres', args: { dia: '2026-12-05', servico_id: CORTE } }] },
      { chamadas: [{ nome: 'agendar', args: { servico_id: CORTE, dia: '2026-12-05', hora: '10:00', nome_cliente: 'João', telefone: '21900000000' } }] },
      { texto: 'Fechado! Sábado às 10h com o Caique.' },
    ])
    const t = montar({ banco, llm })
    await postar(t.handler, payloadTexto('pode marcar sábado 10h, João'))
    await t.fim()

    const agendar = banco.chamadas.find((c) => c.nome === 'publico_agendar')
    expect(agendar.args).toEqual({
      p_slug: 'barber-club', p_servico_id: CORTE, p_profissional_id: null,
      p_inicio: '2026-12-05T13:00:00.000Z', // 10:00 em Brasilia
      p_nome: 'João', p_telefone: '21988887777', p_consentimento: true,
    })
    // o resultado de ver_horarios_livres mostra 10:00 livre com o Caique (Adriano ocupado)
    const resultados = llm.pedidos[1].turnos.at(-1).resultados[0].resposta
    expect(resultados.livres.find((h) => h.hora === '10:00')).toEqual({ hora: '10:00', barbeiro: 'Caique' })
    expect(resultados.livres.at(-1).hora).toBe('13:30') // sabado fecha 14h
    expect(t.whatsapp.enviadas.at(-1).texto).toBe('Fechado! Sábado às 10h com o Caique.')
  })

  it('fica calado quando o dono assumiu a conversa', async () => {
    const t = montar()
    t.banco.conversas.push({ id: 'conv-x', barbearia_id: BARB, wa_id: '5521988887777', humano_ate: new Date(AGORA.getTime() + 60000).toISOString() })
    await postar(t.handler, payloadTexto('oi?'))
    await t.fim()
    expect(t.whatsapp.enviadas).toEqual([])
    expect(t.llm.pedidos).toEqual([])
  })

  it('eco do dono no celular pausa o robô naquela conversa', async () => {
    const t = montar()
    await postar(t.handler, {
      entry: [{ changes: [{ field: 'smb_message_echoes', value: { metadata: { phone_number_id: NUMERO_ID }, message_echoes: [{ to: '5521988887777', id: 'wamid.eco1', type: 'text', text: { body: 'Deixa comigo' } }] } }] }],
    })
    await t.fim()
    expect(t.banco.pausas).toEqual([{ conversaId: 'conv-1', ate: new Date(AGORA.getTime() + 180 * 60000), motivo: 'dono respondeu pelo celular' }])
    expect(t.banco.mensagens[0]).toMatchObject({ autor: 'humano', texto: 'Deixa comigo' })
  })

  it('não processa duas vezes a mesma mensagem reenviada pela Meta', async () => {
    const t = montar({ llm: llmRoteiro([{ texto: 'Oi!' }]) })
    await postar(t.handler, payloadTexto('oi'))
    await postar(t.handler, payloadTexto('oi'))
    await t.fim()
    expect(t.whatsapp.enviadas).toHaveLength(1)
  })

  it('áudio e foto recebem resposta fixa, sem gastar IA', async () => {
    const t = montar({ llm: llmRoteiro([]) })
    const p = payloadTexto('')
    p.entry[0].changes[0].value.messages[0] = { from: '5521988887777', id: 'wamid.a1', type: 'audio', audio: { id: 'x' } }
    await postar(t.handler, p)
    await t.fim()
    expect(t.whatsapp.enviadas[0].texto).toBe(RESPOSTA_MIDIA)
    expect(t.banco.mensagens[0].texto).toBe('[áudio]')
  })

  it('IA fora do ar (cota): avisa o cliente e chama o dono', async () => {
    const t = montar({ llm: llmRoteiro([new ErroIA('gemini 429', { temporario: true, status: 429 })]) })
    await postar(t.handler, payloadTexto('oi'))
    await t.fim()
    expect(t.whatsapp.enviadas[0].texto).toBe(RESPOSTA_RESERVA)
    expect(t.banco.pausas[0].motivo).toMatch(/cota/)
  })

  it('mensagens seguidas: só a mais nova é respondida', async () => {
    const banco = bancoFalso()
    const t = montar({ banco, llm: llmRoteiro([{ texto: 'Claro! Qual dia?' }]), env: { AGRUPAR_MS: '10' }, esperar: async () => {} })
    // as duas chegam no mesmo lote
    const p = payloadTexto('oi')
    p.entry[0].changes[0].value.messages.push({ from: '5521988887777', id: 'wamid.c2', type: 'text', text: { body: 'queria marcar' } })
    await postar(t.handler, p)
    await t.fim()
    expect(t.whatsapp.enviadas).toHaveLength(1)
    expect(t.llm.pedidos[0].turnos).toEqual([{ papel: 'cliente', texto: 'oi' }, { papel: 'cliente', texto: 'queria marcar' }])
  })

  it('cliente que dispara mensagens demais faz o robô pausar', async () => {
    const t = montar({ llm: llmRoteiro([]) })
    for (let i = 0; i < LIMITE_POR_HORA; i++) t.banco.mensagens.push({ id: 1000 + i, conversa_id: 'conv-1', autor: 'cliente', texto: 'x' })
    await postar(t.handler, payloadTexto('mais uma'))
    await t.fim()
    expect(t.whatsapp.enviadas).toEqual([])
    expect(t.banco.pausas[0].motivo).toMatch(/muitas mensagens/)
  })

  it('número sem atendimento ligado é ignorado', async () => {
    const t = montar({ banco: bancoFalso({ config: { ...CONFIG, ativo: false } }) })
    await postar(t.handler, payloadTexto('oi'))
    await t.fim()
    expect(t.whatsapp.enviadas).toEqual([])
  })
})

describe('ferramentas', () => {
  const ctxBase = (rpc = {}) => ({ banco: bancoFalso({ rpc }), publico: PUBLICO, slug: 'barber-club', telefone: '21988887777', agora: AGORA, efeitos: {} })

  it('traduz erro de regra do banco para a IA', async () => {
    const ctx = ctxBase({ publico_agendar: () => { throw new ErroBanco(400, 'P0001', 'horario_ocupado') } })
    const r = await executarFerramenta('agendar', { servico_id: CORTE, dia: '2026-12-05', hora: '10:00', nome_cliente: 'João' }, ctx)
    expect(r).toMatchObject({ ok: false, erro: 'horario_ocupado' })
  })
  it('valida formato antes de chamar o banco', async () => {
    const ctx = ctxBase()
    expect(await executarFerramenta('agendar', { servico_id: CORTE, dia: 'sábado', hora: '10:00', nome_cliente: 'J' }, ctx)).toMatchObject({ erro: 'dia_invalido' })
    expect(await executarFerramenta('agendar', { servico_id: 'xxx', dia: '2026-12-05', hora: '10:00', nome_cliente: 'J' }, ctx)).toMatchObject({ erro: 'servico_invalido' })
    expect(await executarFerramenta('cancelar_agendamento', { agendamento_id: 'abc' }, ctx)).toMatchObject({ erro: 'agendamento_nao_encontrado' })
    expect(ctx.banco.chamadas).toEqual([])
  })
  it('sem celular brasileiro não agenda', async () => {
    const ctx = { ...ctxBase(), telefone: null }
    expect(await executarFerramenta('agendar', { servico_id: CORTE, dia: '2026-12-05', hora: '10:00', nome_cliente: 'J' }, ctx)).toMatchObject({ erro: 'telefone_invalido' })
  })
  it('remarca e cancela sempre com o telefone da conversa', async () => {
    const ctx = ctxBase({
      publico_remarcar: (a) => ({ id: 'novo', inicio: a.p_novo_inicio, profissional: 'Adriano', servico: 'Corte' }),
      publico_cancelar: () => ({ id: AG, status: 'cancelado' }),
    })
    const r = await executarFerramenta('remarcar_agendamento', { agendamento_id: AG, dia: '2026-12-07', hora: '15:30', profissional_id: ADRIANO }, ctx)
    expect(r).toEqual({ ok: true, remarcado: { servico: 'Corte', barbeiro: 'Adriano', quando: 'segunda-feira 07/12/2026 às 15:30' } })
    await executarFerramenta('cancelar_agendamento', { agendamento_id: AG }, ctx)
    expect(ctx.banco.chamadas.map((c) => c.args.p_telefone)).toEqual(['21988887777', '21988887777'])
  })
  it('dia fechado não consulta o banco', async () => {
    const ctx = ctxBase()
    const fechado = { ...PUBLICO, dias_atendimento: [1, 2, 3, 4, 5, 6] }
    const r = await executarFerramenta('ver_horarios_livres', { dia: '2026-12-06', servico_id: CORTE }, { ...ctx, publico: fechado })
    expect(r).toMatchObject({ ok: true, aberto: false, livres: [] })
  })
  it('laço para depois de muitos passos e chama o dono', async () => {
    const roteiro = Array.from({ length: MAX_PASSOS }, () => ({ chamadas: [{ nome: 'meus_agendamentos', args: {} }] }))
    const ctx = ctxBase()
    const texto = await rodarAgente({ llm: llmRoteiro(roteiro), instrucoes: 'x', historico: [{ autor: 'cliente', texto: 'oi' }], ctx })
    expect(texto).toBe(RESPOSTA_RESERVA)
    expect(ctx.efeitos.chamarAtendente).toBeTruthy()
  })
  it('instruções avisam quando o número não é celular brasileiro', () => {
    const t = montarInstrucoes({ barbearia: CONFIG.barbearias, config: CONFIG, publico: PUBLICO, cliente: null, telefone: null, nomePerfil: 'X', agora: AGORA })
    expect(t).toContain('não é celular brasileiro')
    expect(t).toContain('Funcionamento: Segunda a sexta, das 9h às 20h; Sábado, das 9h às 14h; Domingo, das 9h às 13h')
  })
})

describe('provedor Gemini', () => {
  it('converte schema e conversa para o formato do Gemini', () => {
    expect(paraSchemaGemini({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }))
      .toEqual({ type: 'OBJECT', properties: { a: { type: 'STRING' } }, required: ['a'] })
    const bruto = { role: 'model', parts: [{ functionCall: { name: 'f', args: {} }, thoughtSignature: 'sig' }] }
    expect(paraConteudosGemini([
      { papel: 'robo', texto: 'msg antiga do robo' },
      { papel: 'cliente', texto: 'oi' },
      { papel: 'cliente', texto: 'tudo bem?' },
      { papel: 'modelo', bruto },
      { papel: 'resultados', resultados: [{ nome: 'f', resposta: { ok: true } }] },
    ])).toEqual([
      { role: 'user', parts: [{ text: 'oi' }, { text: 'tudo bem?' }] },
      bruto, // volta igual, com a thoughtSignature
      { role: 'user', parts: [{ functionResponse: { name: 'f', response: { ok: true } } }] },
    ])
  })
  it('lê chamada de função e trata cota estourada como temporária', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'meus_agendamentos', args: {} } }] } }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 }))
    const g = criarGemini({ env: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'modelo-x' }, fetch })
    const r = await g.gerar({ instrucoes: 'i', turnos: [{ papel: 'cliente', texto: 'oi' }], ferramentas: [] })
    expect(r.chamadas).toEqual([{ nome: 'meus_agendamentos', args: {} }])
    expect(fetch.mock.calls[0][0]).toContain('/models/modelo-x:generateContent')
    expect(fetch.mock.calls[0][1].headers['x-goog-api-key']).toBe('k')
    await expect(g.gerar({ instrucoes: 'i', turnos: [], ferramentas: [] })).rejects.toMatchObject({ temporario: true, status: 429 })
  })
})

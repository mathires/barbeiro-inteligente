// Logica da Edge Function "whatsapp-webhook" (sem depender do Deno, para ser testada com o vitest).
//
// Fluxo de uma mensagem do cliente:
//   Meta -> POST assinado -> confere assinatura -> responde 200 na hora -> (em segundo plano)
//   acha a barbearia pelo numero -> grava a mensagem (ignora repetida) -> robo pausado? para
//   -> espera alguns segundos para juntar mensagens seguidas -> IA + ferramentas -> envia resposta.
//
// Coexistencia: quando o DONO responde pelo app WhatsApp Business no celular, a Meta manda um
// "eco" (smb_message_echoes). O robo entende que o dono assumiu e fica calado naquela conversa
// por "pausa_humano_min" minutos.
//
// Variaveis de ambiente (secrets da Edge Function):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   o Supabase injeta sozinho
//   META_APP_SECRET                           App Secret do app da Meta (confere a assinatura)
//   WHATSAPP_VERIFY_TOKEN                     texto combinado na configuracao do webhook
//   WHATSAPP_TOKEN                            token de acesso permanente (usuario do sistema)
//   GEMINI_API_KEY                            chave do Google AI Studio
//   GEMINI_MODEL (opcional)                   padrao gemini-3.8-flash
//   WHATSAPP_GRAPH_VERSION (opcional)         padrao v23.0
//   AGRUPAR_MS (opcional)                     espera para juntar mensagens seguidas, padrao 3500

import { assinaturaValida, criarWhatsApp, lerWebhook, limparParaWhatsApp, telefoneDoWaId, textoDaMensagem, tipoEntendido } from './whatsapp.js'
import { criarBanco } from './banco.js'
import { ErroIA, criarGemini } from './gemini.js'
import { RESPOSTA_RESERVA, montarInstrucoes, rodarAgente } from './agente.js'

const LIMITE_CORPO = 512 * 1024
export const LIMITE_POR_HORA = 30
export const RESPOSTA_MIDIA = 'Por enquanto eu só consigo ler mensagens de texto 🙏 Pode escrever o que você precisa?'
const MIN = 60000

export function criarHandler({
  env, fetch: buscar,
  agora = () => new Date(),
  aoFundo = (p) => p,                                   // EdgeRuntime.waitUntil em producao
  esperar = (ms) => new Promise((r) => setTimeout(r, ms)),
  sorte = Math.random,
  deps = {},                                            // banco / llm / whatsapp falsos nos testes
}) {
  const banco = () => (deps.banco ??= criarBanco({ env, fetch: buscar }))
  const llm = () => (deps.llm ??= criarGemini({ env, fetch: buscar }))
  const whatsapp = () => (deps.whatsapp ??= criarWhatsApp({ env, fetch: buscar }))
  const agruparMs = Number(env.AGRUPAR_MS ?? 3500)

  async function responder(rec, conversa, barbeariaId, texto) {
    const limpo = limparParaWhatsApp(texto)
    const wamid = await whatsapp().enviarTexto(rec.numeroId, rec.waId, limpo)
    await banco().gravarMensagem({ barbeariaId, conversaId: conversa.id, wamid, autor: 'robo', texto: limpo })
  }

  const pausado = (conv, t) => conv?.humano_ate && new Date(conv.humano_ate) > t

  async function processarRecebida(rec) {
    const cfg = await banco().configPorNumero(rec.numeroId)
    const b = cfg?.barbearias
    if (!cfg?.ativo || !b?.slug) return

    const texto = textoDaMensagem(rec.mensagem)
    if (texto === null) return // reacao
    const telefone = telefoneDoWaId(rec.waId)
    let conversa = await banco().abrirConversa(b.id, rec.waId, telefone, rec.nome, agora())
    const minha = await banco().gravarMensagem({ barbeariaId: b.id, conversaId: conversa.id, wamid: rec.wamid, autor: 'cliente', texto: texto || '[mensagem vazia]' })
    if (!minha) return // a Meta reenviou uma mensagem ja tratada
    if (pausado(conversa, agora())) return // o dono esta no comando

    if (await banco().contarDoCliente(b.id, conversa.id, new Date(agora() - 60 * MIN)) > LIMITE_POR_HORA) {
      await banco().pausarRobo(b.id, conversa.id, new Date(agora().getTime() + 60 * MIN), 'muitas mensagens em 1 hora')
      return
    }

    if (!tipoEntendido(rec.mensagem)) return responder(rec, conversa, b.id, RESPOSTA_MIDIA)

    // Cliente costuma mandar "oi" + "queria marcar" + "amanha": espera e responde tudo de uma vez.
    // Se chegou mensagem mais nova, quem responde e o processamento dela.
    if (agruparMs > 0) {
      await esperar(agruparMs)
      conversa = (await banco().conversa(b.id, rec.waId)) ?? conversa
      if (pausado(conversa, agora())) return
    }
    const desde = new Date(agora() - 24 * 60 * MIN)
    const historico = (await banco().historico(b.id, conversa.id, desde, 20)).filter((m) => m.texto)
    const ultimaDoCliente = historico.filter((m) => m.autor === 'cliente').at(-1)
    if (ultimaDoCliente && ultimaDoCliente.id !== minha.id) return

    const efeitos = {}
    let resposta
    try {
      const publico = await banco().rpc('publico_barbearia', { p_slug: b.slug })
      if (!publico) throw new Error('agendamento online desligado: o robo precisa das regras da pagina publica')
      const cliente = telefone ? await banco().rpc('robo_contexto_cliente', { p_slug: b.slug, p_telefone: telefone }) : null
      const ctx = { banco: banco(), publico, slug: b.slug, telefone, agora: agora(), efeitos }
      const instrucoes = montarInstrucoes({ barbearia: b, config: cfg, publico, cliente, telefone, nomePerfil: conversa.nome_perfil ?? rec.nome, agora: agora() })
      resposta = await rodarAgente({ llm: llm(), instrucoes, historico, ctx })
    } catch (e) {
      console.error('whatsapp: falha no agente', e?.message ?? e)
      resposta = RESPOSTA_RESERVA
      efeitos.chamarAtendente ??= e instanceof ErroIA && e.temporario ? 'assistente fora do ar (cota da IA ou instabilidade)' : 'erro no assistente'
    }

    await responder(rec, conversa, b.id, resposta)
    if (efeitos.chamarAtendente) {
      await banco().pausarRobo(b.id, conversa.id, new Date(agora().getTime() + cfg.pausa_humano_min * MIN), efeitos.chamarAtendente)
    }
  }

  async function processarEco(eco) {
    const cfg = await banco().configPorNumero(eco.numeroId)
    const b = cfg?.barbearias
    if (!cfg || !b) return
    if (await banco().mensagemExiste(eco.wamid)) return // foi o proprio robo
    const conversa = await banco().abrirConversa(b.id, eco.waId, telefoneDoWaId(eco.waId), null, agora())
    await banco().gravarMensagem({ barbeariaId: b.id, conversaId: conversa.id, wamid: eco.wamid, autor: 'humano', texto: eco.texto || '[mensagem]' })
    await banco().pausarRobo(b.id, conversa.id, new Date(agora().getTime() + cfg.pausa_humano_min * MIN), 'dono respondeu pelo celular')
  }

  async function processar(payload) {
    const { recebidas, ecos } = lerWebhook(payload)
    // ecos primeiro: se o dono respondeu no mesmo lote, o robo ja encontra a conversa pausada
    for (const e of ecos) await processarEco(e).catch((x) => console.error('whatsapp: eco', x?.message ?? x))
    await Promise.all(recebidas.map((r) => processarRecebida(r).catch((x) => console.error('whatsapp: mensagem', x?.message ?? x))))
    if (sorte() < 0.02) await banco().rpc('limpar_mensagens_whatsapp', {}).catch(() => {})
  }

  return async function atender(req) {
    const url = new URL(req.url)

    // Verificacao do webhook (feita uma vez pela Meta ao salvar a configuracao)
    if (req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && env.WHATSAPP_VERIFY_TOKEN &&
        url.searchParams.get('hub.verify_token') === env.WHATSAPP_VERIFY_TOKEN
      return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('proibido', { status: 403 })
    }
    if (req.method !== 'POST') return new Response('metodo nao permitido', { status: 405 })

    const corpo = await req.text()
    if (corpo.length > LIMITE_CORPO) return new Response('grande demais', { status: 413 })
    if (!env.META_APP_SECRET) {
      console.error('whatsapp: META_APP_SECRET nao configurado') // falha fechada: sem segredo, nao processa
      return new Response('indisponivel', { status: 503 })
    }
    if (!(await assinaturaValida(corpo, req.headers.get('x-hub-signature-256'), env.META_APP_SECRET))) {
      return new Response('assinatura invalida', { status: 401 })
    }
    let payload
    try { payload = JSON.parse(corpo) } catch { return new Response('json invalido', { status: 400 }) }

    // Responde 200 na hora (a Meta reenvia se demorar) e trabalha em segundo plano
    aoFundo(processar(payload).catch((e) => console.error('whatsapp: processamento', e?.message ?? e)))
    return new Response('ok', { status: 200 })
  }
}

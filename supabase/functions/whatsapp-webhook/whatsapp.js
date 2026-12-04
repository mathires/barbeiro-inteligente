// Tudo o que e especifico da WhatsApp Cloud API (Meta): assinatura do webhook, leitura do
// payload, normalizacao do telefone e envio de mensagem.

const enc = new TextEncoder()
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

// Comparacao em tempo constante (nao vaza quantos caracteres bateram)
function iguais(a, b) {
  if (a.length !== b.length) return false
  let dif = 0
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return dif === 0
}

// A Meta assina o corpo cru com o App Secret: cabecalho "X-Hub-Signature-256: sha256=<hex>"
export async function assinaturaValida(corpoCru, cabecalho, appSecret) {
  if (!cabecalho || !appSecret || !cabecalho.startsWith('sha256=')) return false
  const chave = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const esperado = hex(await crypto.subtle.sign('HMAC', chave, enc.encode(corpoCru)))
  return iguais(esperado, cabecalho.slice(7).toLowerCase())
}

// wa_id do WhatsApp -> 11 digitos (DDD + celular de 9 comecando por 9), igual ao que o banco guarda.
// Detalhe brasileiro: contas antigas chegam SEM o nono digito ("55 21 9999-0000" vira 552199990000).
// Devolve null para numero estrangeiro ou fixo (o robo responde, mas nao agenda por ele).
export function telefoneDoWaId(waId) {
  let d = String(waId ?? '').replace(/\D/g, '')
  if (!d.startsWith('55') || (d.length !== 12 && d.length !== 13)) return null
  d = d.slice(2)
  if (d.length === 10 && /[6-9]/.test(d[2])) d = `${d.slice(0, 2)}9${d.slice(2)}`
  return /^[1-9][1-9]9\d{8}$/.test(d) ? d : null
}

// Texto legivel de qualquer tipo de mensagem recebida
export function textoDaMensagem(m) {
  switch (m?.type) {
    case 'text': return m.text?.body ?? ''
    case 'button': return m.button?.text ?? ''
    case 'interactive': return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? ''
    case 'audio': return '[áudio]'
    case 'image': return m.image?.caption ? `[foto] ${m.image.caption}` : '[foto]'
    case 'video': return '[vídeo]'
    case 'document': return '[documento]'
    case 'sticker': return '[figurinha]'
    case 'location': return '[localização]'
    case 'contacts': return '[contato]'
    case 'reaction': return null // reacao (emoji numa mensagem) nao pede resposta
    default: return `[${m?.type ?? 'desconhecido'}]`
  }
}

// So texto (ou botao) vai para a IA; o resto recebe uma resposta fixa
export const tipoEntendido = (m) => ['text', 'button', 'interactive'].includes(m?.type)

// Extrai do payload da Meta o que interessa:
//  - recebidas: mensagens de clientes (campo "messages")
//  - ecos: mensagens que o DONO mandou pelo app WhatsApp Business (coexistencia, campo "smb_message_echoes")
export function lerWebhook(payload) {
  const recebidas = []
  const ecos = []
  for (const entrada of payload?.entry ?? []) {
    for (const mudanca of entrada?.changes ?? []) {
      const v = mudanca?.value ?? {}
      const numeroId = v.metadata?.phone_number_id
      if (!numeroId) continue
      if (mudanca.field === 'messages') {
        const nomes = Object.fromEntries((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]))
        for (const m of v.messages ?? []) {
          recebidas.push({ numeroId, waId: m.from, nome: nomes[m.from] ?? null, wamid: m.id, mensagem: m })
        }
      } else if (mudanca.field === 'smb_message_echoes') {
        for (const m of v.message_echoes ?? []) {
          ecos.push({ numeroId, waId: m.to, wamid: m.id, texto: textoDaMensagem(m) ?? '' })
        }
      }
    }
  }
  return { recebidas, ecos }
}

// WhatsApp aceita *negrito* e _italico_, mas nao Markdown de titulo/link. Limpa o que a IA
// as vezes manda e respeita o limite de 4096 caracteres.
export function limparParaWhatsApp(texto) {
  return String(texto ?? '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1: $2')
    .trim()
    .slice(0, 4000)
}

export function criarWhatsApp({ env, fetch: buscar }) {
  const versao = env.WHATSAPP_GRAPH_VERSION || 'v23.0'
  return {
    async enviarTexto(numeroId, para, texto) {
      const r = await buscar(`https://graph.facebook.com/${versao}/${numeroId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.WHATSAPP_TOKEN}` },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: para, type: 'text', text: { body: texto, preview_url: false } }),
      })
      const dados = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(`whatsapp ${r.status}: ${dados?.error?.message ?? 'erro'}`)
      return dados?.messages?.[0]?.id ?? null
    },
  }
}

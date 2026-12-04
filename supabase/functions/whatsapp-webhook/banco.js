// Acesso ao Supabase pela API REST (PostgREST) com a service_role.
// A service_role ignora o RLS: por isso TODA consulta aqui filtra por barbearia_id explicitamente.

export class ErroBanco extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem || `erro ${status}`)
    this.status = status
    this.codigo = codigo // 'P0001' = erro de regra levantado de proposito pelas funcoes do banco
  }
}

export function criarBanco({ env, fetch: buscar }) {
  const url = env.SUPABASE_URL
  const chave = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !chave) throw new Error('SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY ausente')
  const base = { apikey: chave, Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' }

  async function pedir(caminho, { method = 'GET', corpo, prefer } = {}) {
    const r = await buscar(`${url}/rest/v1/${caminho}`, {
      method,
      headers: prefer ? { ...base, Prefer: prefer } : base,
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    })
    const texto = await r.text()
    const dados = texto ? JSON.parse(texto) : null
    if (!r.ok) throw new ErroBanco(r.status, dados?.code, dados?.message)
    return dados
  }

  const q = encodeURIComponent

  return {
    rpc: (funcao, args) => pedir(`rpc/${funcao}`, { method: 'POST', corpo: args }),

    async configPorNumero(numeroId) {
      const linhas = await pedir(
        `atendimento_ia?wa_phone_number_id=eq.${q(numeroId)}&select=*,barbearias(id,nome,slug,endereco,bairro,cidade,agendamento_online)&limit=1`)
      return linhas?.[0] ?? null
    },

    async abrirConversa(barbeariaId, waId, telefone, nome, agora) {
      const linhas = await pedir('conversas_whatsapp?on_conflict=barbearia_id,wa_id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        corpo: { barbearia_id: barbeariaId, wa_id: waId, telefone, ...(nome ? { nome_perfil: nome } : {}), ultima_mensagem_em: agora.toISOString() },
      })
      return linhas[0]
    },

    async conversa(barbeariaId, waId) {
      const linhas = await pedir(`conversas_whatsapp?barbearia_id=eq.${q(barbeariaId)}&wa_id=eq.${q(waId)}&limit=1`)
      return linhas?.[0] ?? null
    },

    async pausarRobo(barbeariaId, conversaId, ate, motivo) {
      await pedir(`conversas_whatsapp?barbearia_id=eq.${q(barbeariaId)}&id=eq.${q(conversaId)}`, {
        method: 'PATCH', corpo: { humano_ate: ate.toISOString(), motivo_humano: motivo },
      })
    },

    // Devolve a linha gravada, ou null se a mensagem (wamid) ja existia: a Meta reenviou e nao
    // processamos de novo
    async gravarMensagem({ barbeariaId, conversaId, wamid, autor, texto }) {
      const linhas = await pedir('mensagens_whatsapp?on_conflict=wamid', {
        method: 'POST',
        prefer: 'resolution=ignore-duplicates,return=representation',
        corpo: { barbearia_id: barbeariaId, conversa_id: conversaId, wamid: wamid ?? null, autor, texto: String(texto).slice(0, 4096) },
      })
      return Array.isArray(linhas) && linhas.length > 0 ? linhas[0] : null
    },

    async mensagemExiste(wamid) {
      const linhas = await pedir(`mensagens_whatsapp?wamid=eq.${q(wamid)}&select=id&limit=1`)
      return linhas.length > 0
    },

    // Ultimas mensagens da conversa (da mais antiga para a mais nova)
    async historico(barbeariaId, conversaId, desde, limite = 20) {
      const linhas = await pedir(
        `mensagens_whatsapp?barbearia_id=eq.${q(barbeariaId)}&conversa_id=eq.${q(conversaId)}&criado_em=gte.${q(desde.toISOString())}&select=id,autor,texto,criado_em&order=criado_em.desc,id.desc&limit=${limite}`)
      return linhas.reverse()
    },

    async contarDoCliente(barbeariaId, conversaId, desde) {
      const linhas = await pedir(
        `mensagens_whatsapp?barbearia_id=eq.${q(barbeariaId)}&conversa_id=eq.${q(conversaId)}&autor=eq.cliente&criado_em=gte.${q(desde.toISOString())}&select=id`)
      return linhas.length
    },
  }
}

// Provedor de IA: Google Gemini (API REST generateContent com chamada de funcoes).
//
// O resto do codigo fala um formato NEUTRO de conversa, para trocar de provedor (Gemini pago,
// Claude etc.) escrevendo so outro arquivo como este:
//   turnos: { papel: 'cliente' | 'robo', texto }           mensagens do historico
//           { papel: 'modelo', bruto }                      resposta crua do provedor (com chamadas de funcao)
//           { papel: 'resultados', resultados: [{ nome, resposta }] }
//   gerar({ instrucoes, turnos, ferramentas }) -> { texto, chamadas: [{ nome, args }], bruto }
//
// Atencao (Gemini 3+): a resposta com chamada de funcao traz "thoughtSignature"; ela precisa voltar
// IGUAL na proxima chamada, por isso guardamos o conteudo cru ("bruto") e o devolvemos sem mexer.

export class ErroIA extends Error {
  constructor(mensagem, { temporario = false, status } = {}) {
    super(mensagem)
    this.temporario = temporario // cota estourada / instabilidade: vale avisar o cliente e chamar o dono
    this.status = status
  }
}

// JSON Schema simples (type minusculo) -> Schema do Gemini (type MAIUSCULO)
export function paraSchemaGemini(s) {
  if (!s || typeof s !== 'object') return s
  const out = {}
  for (const [k, v] of Object.entries(s)) {
    if (k === 'type') out.type = String(v).toUpperCase()
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([n, p]) => [n, paraSchemaGemini(p)]))
    else if (k === 'items') out.items = paraSchemaGemini(v)
    else out[k] = v
  }
  return out
}

export function paraConteudosGemini(turnos) {
  const conteudos = []
  const juntar = (role, parts) => {
    const ultimo = conteudos.at(-1)
    if (ultimo && ultimo.role === role && !ultimo._bruto) ultimo.parts.push(...parts)
    else conteudos.push({ role, parts })
  }
  for (const t of turnos) {
    if (t.papel === 'cliente') juntar('user', [{ text: t.texto }])
    else if (t.papel === 'robo') juntar('model', [{ text: t.texto }])
    else if (t.papel === 'modelo') conteudos.push({ ...t.bruto, role: 'model', _bruto: true })
    else if (t.papel === 'resultados') {
      conteudos.push({ role: 'user', parts: t.resultados.map((r) => ({ functionResponse: { name: r.nome, response: r.resposta } })) })
    }
  }
  while (conteudos.length && conteudos[0].role !== 'user') conteudos.shift() // a conversa comeca pelo cliente
  return conteudos.map(({ _bruto, ...c }) => c)
}

export function criarGemini({ env, fetch: buscar }) {
  const chave = env.GEMINI_API_KEY
  const modelo = env.GEMINI_MODEL || 'gemini-3.8-flash'
  if (!chave) throw new Error('GEMINI_API_KEY ausente')

  return {
    nome: `gemini:${modelo}`,
    async gerar({ instrucoes, turnos, ferramentas }) {
      let r
      try {
        r = await buscar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: instrucoes }] },
            contents: paraConteudosGemini(turnos),
            tools: [{ functionDeclarations: ferramentas.map((f) => ({ name: f.nome, description: f.descricao, parameters: paraSchemaGemini(f.parametros) })) }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
          }),
        })
      } catch (e) {
        throw new ErroIA(`gemini inacessivel: ${e?.message ?? e}`, { temporario: true })
      }
      const dados = await r.json().catch(() => ({}))
      if (!r.ok) {
        throw new ErroIA(`gemini ${r.status}: ${dados?.error?.message ?? 'erro'}`, { temporario: r.status === 429 || r.status >= 500, status: r.status })
      }
      const conteudo = dados?.candidates?.[0]?.content
      if (!conteudo?.parts?.length) {
        throw new ErroIA(`gemini sem resposta (${dados?.candidates?.[0]?.finishReason ?? dados?.promptFeedback?.blockReason ?? '?'})`)
      }
      const texto = conteudo.parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim()
      const chamadas = conteudo.parts.filter((p) => p.functionCall).map((p) => ({ nome: p.functionCall.name, args: p.functionCall.args ?? {} }))
      return { texto, chamadas, bruto: conteudo }
    },
  }
}

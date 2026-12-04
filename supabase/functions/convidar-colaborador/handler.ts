// Logica da Edge Function "convidar-colaborador" (sem depender do Deno, para ser testada com o vitest).
//
// Papel: UNICA porta para ligar um login ao cadastro de um profissional (barbeiro).
//  1. Confere o login de quem chamou (token do dono) no Auth do Supabase.
//  2. Confere que o profissional pertence a uma barbearia DESSE dono.
//  3. E-mail novo: cria o usuario com um link de convite (generate_link, tipo "invite"). O link NAO e
//     enviado por e-mail: volta para o dono mandar pelo WhatsApp (sem depender do SMTP do Supabase).
//     E-mail que ja tem conta: so liga o cadastro; o barbeiro entra com a senha que ja tem.
//     (Nunca gera link de acesso para conta existente: isso deixaria o dono entrar na conta de outra pessoa.)
//  4. Liga o login ao profissional pela funcao vincular_colaborador (so service_role executa).
//
// Variaveis de ambiente
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   (o Supabase injeta sozinho)
//   ALLOWED_ORIGINS                           (opcional, separadas por virgula; sites que podem chamar)

type Env = Record<string, string | undefined>
type Deps = { env: Env; fetch: typeof fetch }

const ORIGENS_PADRAO = [
  'https://barbeiro-inteligente.demonfoxninja123.workers.dev',
  'http://localhost:5173',
  'http://localhost:4173',
]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const LIMITE_CORPO = 4 * 1024

export function criarHandler({ env, fetch: buscar }: Deps) {
  const permitidas = (env.ALLOWED_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean)) ?? ORIGENS_PADRAO

  const cabecalhos = (req: Request) => {
    const origem = req.headers.get('origin')
    const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Origin' }
    if (origem && permitidas.includes(origem)) {
      h['Access-Control-Allow-Origin'] = origem
      h['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
      h['Access-Control-Allow-Headers'] = 'content-type, apikey, authorization, x-client-info'
      h['Access-Control-Max-Age'] = '600'
    }
    return h
  }

  return async function atender(req: Request): Promise<Response> {
    const h = cabecalhos(req)
    const responder = (status: number, corpo: unknown) => new Response(status === 204 ? null : JSON.stringify(corpo), { status, headers: h })
    const falha = (status: number, erro: string, mensagem: string) => responder(status, { erro, mensagem })

    if (req.method === 'OPTIONS') return responder(204, null)
    if (req.method !== 'POST') return falha(405, 'metodo_nao_permitido', 'Use POST.')

    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return falha(401, 'sem_login', 'Entre no app de novo para liberar o acesso.')

    let dados: Record<string, unknown>
    try {
      const texto = await req.text()
      if (texto.length > LIMITE_CORPO) return falha(413, 'corpo_grande', 'Pedido grande demais.')
      dados = JSON.parse(texto)
      if (dados === null || typeof dados !== 'object' || Array.isArray(dados)) throw new Error('formato')
    } catch {
      return falha(400, 'pedido_invalido', 'Pedido inválido.')
    }

    const profissionalId = typeof dados.profissional_id === 'string' ? dados.profissional_id : ''
    const email = typeof dados.email === 'string' ? dados.email.trim().toLowerCase() : ''
    if (!UUID.test(profissionalId)) return falha(400, 'pedido_invalido', 'Profissional inválido.')
    if (email.length > 120 || !EMAIL.test(email)) return falha(422, 'email_invalido', 'Informe um e-mail válido, por exemplo nome@gmail.com.')
    const retornoPedido = typeof dados.retorno === 'string' ? dados.retorno : ''
    const retorno = permitidas.some((o) => retornoPedido === o || retornoPedido.startsWith(`${o}/`)) ? retornoPedido : permitidas[0]

    const url = env.SUPABASE_URL
    const chave = env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !chave) {
      console.error('convidar-colaborador: SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY ausente')
      return falha(503, 'servico_indisponivel', 'Serviço indisponível no momento. Tente de novo em instantes.')
    }
    const admin = { apikey: chave, Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' }
    const indisponivel = () => falha(503, 'servico_indisponivel', 'Serviço indisponível no momento. Tente de novo em instantes.')
    const ler = async (r: Response) => { try { return await r.json() } catch { return {} } }

    try {
      // 1) Quem esta pedindo
      const ru = await buscar(`${url}/auth/v1/user`, { headers: { apikey: chave, Authorization: `Bearer ${token}` } })
      if (!ru.ok) return falha(401, 'sem_login', 'Entre no app de novo para liberar o acesso.')
      const dono = await ru.json() as { id?: string; email?: string }
      if (!dono.id) return falha(401, 'sem_login', 'Entre no app de novo para liberar o acesso.')
      if (dono.email && dono.email.toLowerCase() === email) {
        return falha(422, 'email_do_dono', 'Esse é o seu e-mail. Use o e-mail pessoal do barbeiro.')
      }

      // 2) O profissional e de uma barbearia desse dono?
      const rp = await buscar(
        `${url}/rest/v1/profissionais?id=eq.${profissionalId}&select=id,nome,barbearias(dono_id)`,
        { headers: admin },
      )
      if (!rp.ok) return indisponivel()
      const [prof] = await rp.json() as Array<{ id: string; nome: string; barbearias: { dono_id: string } | null }>
      if (!prof || prof.barbearias?.dono_id !== dono.id) return falha(404, 'profissional_nao_encontrado', 'Profissional não encontrado.')

      // 3) Convite (cria o usuario) ou conta ja existente
      const rl = await buscar(`${url}/auth/v1/admin/generate_link`, {
        method: 'POST', headers: admin,
        body: JSON.stringify({ type: 'invite', email, redirect_to: retorno, data: { nome: prof.nome, papel: 'colaborador' } }),
      })
      let link: string | null = null
      if (rl.ok) {
        const corpo = await rl.json() as { action_link?: string; properties?: { action_link?: string } }
        link = corpo.action_link ?? corpo.properties?.action_link ?? null
        if (!link) { console.error('convidar-colaborador: generate_link sem action_link'); return indisponivel() }
      } else {
        const erro = await ler(rl) as { error_code?: string; code?: string | number; msg?: string; message?: string }
        const jaExiste = erro.error_code === 'email_exists' || /already (been )?registered|already exists/i.test(`${erro.msg ?? erro.message ?? ''}`)
        if (!jaExiste) {
          console.error('convidar-colaborador: generate_link falhou', rl.status, erro.error_code ?? erro.code)
          return indisponivel()
        }
      }

      // 4) Liga o login ao cadastro
      const rv = await buscar(`${url}/rest/v1/rpc/vincular_colaborador`, {
        method: 'POST', headers: admin, body: JSON.stringify({ p_profissional: profissionalId, p_email: email }),
      })
      if (!rv.ok) {
        const erro = await ler(rv) as { code?: string; message?: string }
        if (erro.code === '23505') return falha(409, 'ja_vinculado', 'Esse e-mail já está ligado a outro profissional desta barbearia.')
        console.error('convidar-colaborador: vincular falhou', rv.status, erro.code, erro.message)
        return falha(500, 'erro_interno', 'Não foi possível liberar o acesso agora. Tente de novo.')
      }

      return responder(200, { novo: Boolean(link), link, email })
    } catch (e) {
      console.error('convidar-colaborador: falha de rede', e instanceof Error ? e.message : e)
      return indisponivel()
    }
  }
}

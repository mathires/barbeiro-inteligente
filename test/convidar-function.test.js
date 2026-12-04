import { describe, it, expect, vi } from 'vitest'
import { criarHandler } from '../supabase/functions/convidar-colaborador/handler.ts'

const URL_SB = 'https://x.supabase.co'
const ORIGEM = 'https://barbeiro-inteligente.demonfoxninja123.workers.dev'
const PROF = '11111111-1111-4111-8111-111111111111'
const DONO = { id: 'dono-1', email: 'dono@gmail.com' }

// Simula o Supabase: cada rota responde conforme o cenario
function cenario({ usuario = DONO, donoDoProf = 'dono-1', convite = 'ok', vinculo = 'ok' } = {}) {
  const chamadas = []
  const fetch = vi.fn(async (url, init = {}) => {
    chamadas.push({ url, init })
    const json = (status, corpo) => new Response(JSON.stringify(corpo), { status })
    if (url.endsWith('/auth/v1/user')) return usuario ? json(200, usuario) : json(401, { msg: 'invalid' })
    if (url.includes('/rest/v1/profissionais')) return json(200, donoDoProf ? [{ id: PROF, nome: 'Caique', barbearias: { dono_id: donoDoProf } }] : [])
    if (url.endsWith('/auth/v1/admin/generate_link')) {
      if (convite === 'ok') return json(200, { id: 'novo-user', email: 'caique@gmail.com', action_link: 'https://x.supabase.co/auth/v1/verify?token=t&type=invite' })
      if (convite === 'existe') return json(422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' })
      return json(500, { msg: 'boom' })
    }
    if (url.endsWith('/rest/v1/rpc/vincular_colaborador')) {
      if (vinculo === 'ok') return json(200, 'user-id')
      return json(409, { code: '23505', message: 'duplicate key' })
    }
    return json(404, {})
  })
  const atender = criarHandler({ env: { SUPABASE_URL: URL_SB, SUPABASE_SERVICE_ROLE_KEY: 'srv' }, fetch })
  return { atender, fetch, chamadas }
}

const pedido = (corpo, { token = 'tok-dono', origem = ORIGEM, metodo = 'POST' } = {}) => new Request('https://f/convidar', {
  method: metodo,
  headers: { origin: origem, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: metodo === 'POST' ? JSON.stringify(corpo) : undefined,
})
const corpoOk = { profissional_id: PROF, email: ' Caique@Gmail.com ', retorno: `${ORIGEM}/` }

describe('Edge Function convidar-colaborador', () => {
  it('e-mail novo: gera link de convite (sem enviar e-mail) e liga o login ao profissional', async () => {
    const { atender, chamadas } = cenario()
    const r = await atender(pedido(corpoOk))
    expect(r.status).toBe(200)
    const corpo = await r.json()
    expect(corpo).toEqual({ novo: true, link: 'https://x.supabase.co/auth/v1/verify?token=t&type=invite', email: 'caique@gmail.com' })
    const convite = JSON.parse(chamadas.find((c) => c.url.endsWith('generate_link')).init.body)
    expect(convite).toMatchObject({ type: 'invite', email: 'caique@gmail.com', redirect_to: `${ORIGEM}/`, data: { nome: 'Caique' } })
    const vinc = JSON.parse(chamadas.find((c) => c.url.endsWith('vincular_colaborador')).init.body)
    expect(vinc).toEqual({ p_profissional: PROF, p_email: 'caique@gmail.com' })
    expect(r.headers.get('access-control-allow-origin')).toBe(ORIGEM)
  })

  it('conta existente: so liga, sem link (o dono nunca recebe link de entrada na conta de outra pessoa)', async () => {
    const { atender, chamadas } = cenario({ convite: 'existe' })
    const r = await atender(pedido(corpoOk))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ novo: false, link: null, email: 'caique@gmail.com' })
    expect(chamadas.filter((c) => c.url.endsWith('generate_link'))).toHaveLength(1) // nada de magic link
  })

  it('profissional de outro dono: 404 e nenhum convite criado', async () => {
    const { atender, chamadas } = cenario({ donoDoProf: 'outro-dono' })
    const r = await atender(pedido(corpoOk))
    expect(r.status).toBe(404)
    expect(chamadas.some((c) => c.url.endsWith('generate_link'))).toBe(false)
  })

  it('sem login ou token invalido: 401', async () => {
    expect((await cenario().atender(pedido(corpoOk, { token: null }))).status).toBe(401)
    expect((await cenario({ usuario: null }).atender(pedido(corpoOk))).status).toBe(401)
  })

  it('valida e-mail, id e o proprio e-mail do dono', async () => {
    const { atender } = cenario()
    expect((await atender(pedido({ ...corpoOk, email: 'sem-arroba' }))).status).toBe(422)
    expect((await atender(pedido({ ...corpoOk, profissional_id: 'x' }))).status).toBe(400)
    const r = await atender(pedido({ ...corpoOk, email: 'DONO@gmail.com' }))
    expect(r.status).toBe(422)
    expect((await r.json()).erro).toBe('email_do_dono')
  })

  it('e-mail ja ligado a outro profissional da barbearia: 409 com mensagem clara', async () => {
    const r = await cenario({ convite: 'existe', vinculo: 'duplicado' }).atender(pedido(corpoOk))
    expect(r.status).toBe(409)
    expect((await r.json()).mensagem).toMatch(/já está ligado/)
  })

  it('retorno fora dos sites permitidos cai no endereco padrao; OPTIONS e GET', async () => {
    const { atender, chamadas } = cenario()
    await atender(pedido({ ...corpoOk, retorno: 'https://golpe.com/' }))
    expect(JSON.parse(chamadas.find((c) => c.url.endsWith('generate_link')).init.body).redirect_to).toBe(ORIGEM)
    expect((await atender(pedido(null, { metodo: 'OPTIONS' }))).status).toBe(204)
    expect((await atender(pedido(null, { metodo: 'GET' }))).status).toBe(405)
  })

  it('falha inesperada do Auth nao vaza detalhes', async () => {
    const r = await cenario({ convite: 'erro' }).atender(pedido(corpoOk))
    expect(r.status).toBe(503)
    expect(JSON.stringify(await r.json())).not.toMatch(/boom/)
  })
})

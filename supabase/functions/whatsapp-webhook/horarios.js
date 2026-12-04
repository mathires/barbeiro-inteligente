// Calculo de horarios livres para o robo do WhatsApp.
//
// COPIA de src/lib/agendaPublica.js (e de somarDias/horaDeMinutos de src/lib/agenda.js), porque a
// Edge Function e publicada sozinha e nao enxerga a pasta src/. O teste
// test/whatsapp-horarios-paridade.test.js compara as duas versoes: se alguem mudar a regra da
// pagina publica e esquecer daqui, o teste quebra. A palavra final continua sendo do banco
// (publico_agendar recusa o que estiver fora das regras).

export const QUALQUER = 'qualquer'
export const FUSO_PADRAO = 'America/Sao_Paulo'

const dois = (n) => String(n).padStart(2, '0')
export const minutosDeHora = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
export const horaDeMinutos = (m) => `${dois(Math.floor(m / 60))}:${dois(m % 60)}`

export function somarDias(dia, n) {
  const [a, m, d] = dia.split('-').map(Number)
  const x = new Date(Date.UTC(a, m - 1, d + n))
  return `${x.getUTCFullYear()}-${dois(x.getUTCMonth() + 1)}-${dois(x.getUTCDate())}`
}

export function hojeNoFuso(agora = new Date(), fuso = FUSO_PADRAO) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(agora).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}

export function diaDaSemana(dia) {
  const [a, m, d] = dia.split('-').map(Number)
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay()
}

function deslocamentoMin(data, fuso) {
  const nome = new Intl.DateTimeFormat('en-US', { timeZone: fuso, timeZoneName: 'longOffset' })
    .formatToParts(data).find((x) => x.type === 'timeZoneName')?.value ?? 'GMT'
  const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(nome)
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0
}

export function instanteNoFuso(dia, hora, fuso = FUSO_PADRAO) {
  const [a, m, d] = dia.split('-').map(Number)
  const [h, mi] = hora.split(':').map(Number)
  const chute = Date.UTC(a, m - 1, d, h, mi)
  return chute - deslocamentoMin(new Date(chute), fuso) * 60000
}

export function expedienteDoDia(config, n) {
  const d = config.horarios?.[n] ?? config.horarios?.[String(n)]
  return { abre: d?.abre ?? config.abertura, fecha: d?.fecha ?? config.fechamento }
}

export function horariosReais({ config, servico, profissionais, profissionalId, dia, ocupacao = [], agora = new Date() }) {
  const fuso = config.fuso ?? FUSO_PADRAO
  const passo = config.passo_min
  const exp = expedienteDoDia(config, diaDaSemana(dia))
  const abre = minutosDeHora(exp.abre)
  const fecha = minutosDeHora(exp.fecha)
  const duracao = servico.duracao_min
  const cedo = agora.getTime() + config.antecedencia_min * 60000
  const tarde = agora.getTime() + config.janela_dias * 86400000
  const abertoNoDia = config.dias_atendimento.includes(diaDaSemana(dia))
  const donos = profissionalId === QUALQUER ? profissionais.map((p) => p.id) : [profissionalId]
  const ocupados = ocupacao.map((o) => ({ p: o.profissional_id, ini: Date.parse(o.inicio), fim: Date.parse(o.fim) }))

  const lista = []
  for (let m = Math.ceil(abre / passo) * passo; m + duracao <= fecha; m += passo) {
    const hora = horaDeMinutos(m)
    const ini = instanteNoFuso(dia, hora, fuso)
    const fim = ini + duracao * 60000
    const livreCom = donos.find((id) => !ocupados.some((o) => o.p === id && o.ini < fim && o.fim > ini)) ?? null
    lista.push({ hora, livre: abertoNoDia && ini >= cedo && ini <= tarde && livreCom !== null, profissionalId: livreCom })
  }
  return lista
}

const horaCurta = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return m ? `${h}h${dois(m)}` : `${h}h` }

function listarDias(dias) {
  const nomes = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
  const ordem = [1, 2, 3, 4, 5, 6, 0]
  const abertos = ordem.filter((d) => dias.includes(d))
  const faixas = []
  for (const d of abertos) {
    const ultima = faixas.at(-1)
    if (ultima && ordem.indexOf(ultima.at(-1)) + 1 === ordem.indexOf(d)) ultima.push(d)
    else faixas.push([d])
  }
  const itens = faixas.flatMap((f) => (f.length >= 3 ? [`${nomes[f[0]]} a ${nomes[f.at(-1)]}`] : f.map((d) => nomes[d])))
  return itens.length > 1 ? `${itens.slice(0, -1).join(', ')} e ${itens.at(-1)}` : (itens[0] ?? '')
}
const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1)

export function descricaoExpediente(config) {
  const grupos = new Map()
  for (const d of [1, 2, 3, 4, 5, 6, 0].filter((n) => config.dias_atendimento.includes(n))) {
    const { abre, fecha } = expedienteDoDia(config, d)
    const chave = `${abre}-${fecha}`
    grupos.set(chave, [...(grupos.get(chave) ?? []), d])
  }
  return [...grupos].map(([chave, dias]) => {
    const [abre, fecha] = chave.split('-')
    return `${maiuscula(listarDias(dias))}, das ${horaCurta(abre)} às ${horaCurta(fecha)}`
  }).join('; ')
}

export function partesNoFuso(iso, fuso = FUSO_PADRAO) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` }
}

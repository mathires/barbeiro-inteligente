import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { supabase, configurado } from './lib/supabase.js'
import { nomeDoEmail } from './lib/formato.js'
import Login from './pages/Login.jsx'
import NovaSenha from './pages/NovaSenha.jsx'
import NovaBarbearia from './pages/NovaBarbearia.jsx'
import EmBreve from './pages/EmBreve.jsx'
import Layout from './components/Layout.jsx'
import { useRota } from './hooks/useRota.js'
import { useBadges } from './hooks/useBadges.js'
import { limparCache } from './lib/cache.js'
import { lerRotaPublica } from './lib/agendaPublica.js'
import { esconderSplash } from './lib/splash.js'
import { retornoInicial, emRecuperacao, emConvite, marcarRecuperacao, limparRecuperacao, mensagemErroLink } from './lib/retornoAuth.js'

// Cada tela vira um arquivo separado, baixado so quando e aberta (o app abre mais rapido).
// Depois do primeiro carregamento, as demais sao baixadas em segundo plano para o menu ser instantaneo.
const carregadores = {
  inicio: () => import('./pages/Inicio.jsx'),
  agenda: () => import('./pages/Agenda.jsx'),
  receitas: () => import('./pages/Receitas.jsx'),
  despesas: () => import('./pages/Despesas.jsx'),
  clientes: () => import('./pages/Clientes.jsx'),
  servicos: () => import('./pages/Servicos.jsx'),
  profissionais: () => import('./pages/Profissionais.jsx'),
  produtos: () => import('./pages/Produtos.jsx'),
  relatorios: () => import('./pages/Relatorios.jsx'),
  'agendamento-online': () => import('./pages/AgendamentoOnline.jsx'),
}
const Paginas = Object.fromEntries(Object.entries(carregadores).map(([rota, f]) => [rota, lazy(f)]))
const agendarOcioso = (f) => ('requestIdleCallback' in window ? window.requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 1500))

function Esqueleto() {
  return (
    <div className="wrap" role="status" aria-label="Carregando">
      <div className="sk" style={{ height: 44, width: 'min(260px, 60%)' }} />
      <div className="sk" style={{ height: 120 }} />
      <div className="sk" style={{ height: 220 }} />
    </div>
  )
}

// Pagina publica de agendamento (#/agendar): carrega sob demanda e nao exige login
const AgendarPublico = lazy(() => import('./pages/AgendarPublico.jsx'))
// Area do colaborador (barbeiro com login liberado pelo dono): arquivo separado, o dono nunca baixa
const PainelColaborador = lazy(() => import('./pages/PainelColaborador.jsx'))
const CancelarPublico = lazy(() => import('./pages/CancelarPublico.jsx'))

// Montado dentro do Suspense: so executa quando a tela carregada sob demanda aparece
function SplashOff() {
  useEffect(() => { esconderSplash() }, [])
  return null
}

const CHAVE_BARBEARIA = 'bi-barbearia-ativa'

function lerAtiva() {
  try { return localStorage.getItem(CHAVE_BARBEARIA) } catch { return null }
}
function gravarAtiva(id) {
  try { localStorage.setItem(CHAVE_BARBEARIA, id) } catch { /* sem armazenamento: segue sem lembrar */ }
}

export default function App() {
  const rotaPublica = lerRotaPublica(useRota('inicio'))
  const [sessao, setSessao] = useState(undefined) // undefined = carregando
  const [perfil, setPerfil] = useState(null)
  const [barbearias, setBarbearias] = useState(null) // null = carregando
  const [vinculos, setVinculos] = useState([]) // cadastros de profissional ligados a este login (acesso de colaborador)
  const [ativaId, setAtivaId] = useState(lerAtiva())
  const [erro, setErro] = useState('')
  // Chegou pelo link "redefinir senha" do e-mail: mostra a tela de nova senha antes de qualquer outra
  const [recuperando, setRecuperando] = useState(() => emRecuperacao())
  const avisoLink = retornoInicial?.tipo === 'erro' ? mensagemErroLink(retornoInicial.codigo) : ''

  // 1) Sessao de login
  useEffect(() => {
    if (!configurado) { setSessao(null); return }
    supabase.auth.getSession().then(({ data }) => {
      setSessao(data.session)
      // Link invalido/expirado: o Supabase deixa o erro no "#" (que o app usa como rota). Limpa para nao virar tela vazia.
      if (retornoInicial?.tipo === 'erro' && /error/.test(window.location.hash)) {
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#/inicio`)
      }
    })
    const { data } = supabase.auth.onAuthStateChange((evento, s) => {
      if (evento === 'PASSWORD_RECOVERY') { marcarRecuperacao(); setRecuperando(true) }
      if (evento === 'SIGNED_OUT') { limparRecuperacao(); setRecuperando(false) }
      setSessao(s)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  // 2) Perfil + barbearias do dono (o RLS ja filtra: so vem o que e dele) + vinculos de colaborador
  const carregar = useCallback(async () => {
    setErro('')
    const [p, b, v] = await Promise.all([
      supabase.from('perfis').select('nome').maybeSingle(),
      supabase.from('barbearias').select('id, nome, bairro').order('criado_em'),
      // Falha aqui nao derruba o app do dono: so significa "sem acesso de colaborador"
      Promise.resolve(supabase.rpc?.('meus_vinculos')).then((r) => (r && !r.error ? r.data ?? [] : [])).catch(() => []),
    ])
    if (p.error || b.error) {
      setErro('Não foi possível carregar seus dados. Tente novamente.')
      return
    }
    setPerfil(p.data)
    setVinculos(v)
    setBarbearias(b.data)
    setAtivaId((atual) => (b.data.some((x) => x.id === atual) ? atual : b.data[0]?.id ?? null))
  }, [])

  const precisaNovaSenha = !!sessao && recuperando
  useEffect(() => {
    if (sessao && !precisaNovaSenha) carregar()
    else if (!sessao) { setPerfil(null); setBarbearias(null); setVinculos([]); limparCache() }
  }, [sessao, precisaNovaSenha, carregar])

  useEffect(() => { if (ativaId) gravarAtiva(ativaId) }, [ativaId])

  // Splash: some quando ha o que mostrar (login, erro, ou dados carregados). Pagina publica usa o SplashOff.
  const pronto = !rotaPublica && (!configurado || sessao === null || !!erro || precisaNovaSenha || (!!sessao && barbearias !== null))
  useEffect(() => { if (pronto) esconderSplash() }, [pronto])

  if (rotaPublica) {
    return (
      <Suspense fallback={<main className="centro"><p className="mudo">Carregando...</p></main>}>
        <SplashOff />
        {rotaPublica.tipo === 'cancelar'
          ? <CancelarPublico slug={rotaPublica.slug} id={rotaPublica.id} />
          : <AgendarPublico slug={rotaPublica.slug} />}
      </Suspense>
    )
  }

  if (!configurado) {
    return (
      <main className="centro">
        <div className="cartao">
          <h1>Falta configurar</h1>
          <p>Crie o arquivo <code>.env</code> com a URL e a chave pública do Supabase (veja <code>.env.example</code>) e reinicie.</p>
        </div>
      </main>
    )
  }

  if (sessao === undefined) return <main className="centro"><p className="mudo">Carregando...</p></main>
  if (!sessao) return <Login aviso={avisoLink} />

  if (precisaNovaSenha) {
    return (
      <NovaSenha
        email={sessao.user?.email}
        convite={emConvite()}
        onConcluida={() => { limparRecuperacao(); setRecuperando(false); window.location.hash = '#/inicio' }}
        onSair={() => supabase.auth.signOut()}
      />
    )
  }

  if (erro) {
    return (
      <main className="centro">
        <div className="cartao">
          <p role="alert" className="erro">{erro}</p>
          <button className="btn primary" onClick={carregar}>Tentar de novo</button>
        </div>
      </main>
    )
  }

  if (barbearias === null) return <main className="centro"><p className="mudo">Carregando...</p></main>

  const nome = perfil?.nome || nomeDoEmail(sessao.user.email)

  // Colaborador: nao e dono de nenhuma barbearia, mas tem cadastro de profissional ligado ao login
  if (barbearias.length === 0 && vinculos.length > 0) {
    return (
      <Suspense fallback={<Esqueleto />}>
        <SplashOff />
        <PainelColaborador nome={nome} vinculos={vinculos} />
      </Suspense>
    )
  }

  if (barbearias.length === 0) {
    return <NovaBarbearia onCriada={carregar} onSair={() => supabase.auth.signOut()} />
  }

  const ativa = barbearias.find((b) => b.id === ativaId) ?? barbearias[0]

  return <Aplicativo nome={nome} barbearias={barbearias} ativa={ativa} onTrocar={setAtivaId} />
}

// Area logada: menu + pagina escolhida pela rota (#/clientes, #/agenda...)
function Aplicativo({ nome, barbearias, ativa, onTrocar }) {
  const rota = useRota('inicio')
  const badges = useBadges(ativa.id, rota)
  // key={ativa.id}: ao trocar de barbearia, as telas recomecam do zero (sem dados da outra)
  const id = ativa.id
  const Pagina = Paginas[rota]
  const props = rota === 'inicio' ? { nome, ativa } : rota === 'profissionais' ? { barbeariaId: id, barbeariaNome: ativa.nome } : { barbeariaId: id }

  // Com o app aberto, aquece as outras telas durante um momento ocioso
  useEffect(() => {
    const h = agendarOcioso(() => Object.values(carregadores).forEach((f) => f().catch(() => {})))
    return () => ('cancelIdleCallback' in window && typeof h === 'number' ? window.cancelIdleCallback(h) : clearTimeout(h))
  }, [])
  return (
    <Layout rota={rota} nome={nome} barbearias={barbearias} ativa={ativa} onTrocar={onTrocar} badges={badges}>
      {Pagina ? <Suspense fallback={<Esqueleto />}><Pagina key={id} {...props} /></Suspense> : <EmBreve />}
    </Layout>
  )
}

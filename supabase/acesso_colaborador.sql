-- =====================================================================
-- Acesso do colaborador (barbeiro): recebimentos e despesas privadas
--
-- Muda a premissa "app só do dono": o dono continua sendo o único que
-- administra a barbearia, mas pode dar a cada profissional um login de
-- LEITURA dos próprios recebimentos. O colaborador também anota as despesas
-- dele, que só ele enxerga.
--
-- Peças:
--  1. profissionais.usuario_id  -> liga o cadastro do barbeiro a um login.
--     Só a Edge Function de convite (service_role) consegue preencher.
--  2. agendamentos.comissao_pct -> "foto" da % no momento da conclusão.
--     Mudar a % do barbeiro depois não reescreve meses passados.
--  3. repasses                  -> pagamento de comissão ao barbeiro. Cada
--     repasse gera a despesa "Comissões" da barbearia (uma fonte só).
--  4. despesas_colaborador      -> despesas privadas do barbeiro (RLS por
--     usuário; o dono NÃO enxerga).
--  5. Funções de leitura        -> o colaborador lê só o necessário dos
--     próprios atendimentos (sem telefone nem observações de clientes).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Vínculo profissional <-> login
-- ---------------------------------------------------------------------
alter table public.profissionais
  add column if not exists usuario_id   uuid references auth.users (id) on delete set null,
  add column if not exists acesso_email text;

-- Um login aparece no máximo uma vez por barbearia (pode atender em duas barbearias diferentes)
create unique index if not exists profissionais_barbearia_usuario_uq
  on public.profissionais (barbearia_id, usuario_id) where usuario_id is not null;
create index if not exists profissionais_usuario_idx on public.profissionais (usuario_id) where usuario_id is not null;

-- Pelo app (papéis authenticated/anon) dá para REMOVER o acesso, mas não para apontar
-- o cadastro para um login qualquer: isso só a Edge Function de convite faz (service_role).
create or replace function public.trava_vinculo_colaborador() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.usuario_id is not null
     and (tg_op = 'INSERT' or new.usuario_id is distinct from old.usuario_id)
     and current_user in ('authenticated', 'anon') then
    raise exception 'O acesso do colaborador só pode ser liberado pelo convite.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trava_vinculo on public.profissionais;
create trigger trava_vinculo
  before insert or update of usuario_id on public.profissionais
  for each row execute function public.trava_vinculo_colaborador();

-- Liga o login (achado pelo e-mail) ao cadastro do profissional. Só a Edge Function
-- convidar-colaborador chama (service_role), depois de conferir que quem pediu é o dono.
create or replace function public.vincular_colaborador(p_profissional uuid, p_email text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_usuario uuid;
begin
  select id into v_usuario from auth.users where lower(email) = lower(trim(p_email));
  if v_usuario is null then raise exception 'usuario_nao_encontrado'; end if;
  update public.profissionais set usuario_id = v_usuario, acesso_email = lower(trim(p_email)) where id = p_profissional;
  if not found then raise exception 'profissional_nao_encontrado'; end if;
  return v_usuario;
end $$;

-- Logins (profissional_id) do usuário atual. Usada nas regras de segurança.
create or replace function public.meus_profissionais() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select id from public.profissionais where usuario_id = (select auth.uid())
$$;

-- ---------------------------------------------------------------------
-- 2. Comissão congelada no atendimento
-- ---------------------------------------------------------------------
alter table public.agendamentos
  add column if not exists comissao_pct numeric(5,2) check (comissao_pct between 0 and 100);

-- Atendimentos já concluídos recebem a % atual (melhor informação disponível)
update public.agendamentos a
   set comissao_pct = p.comissao_pct
  from public.profissionais p
 where a.status = 'concluido' and a.comissao_pct is null
   and p.id = a.profissional_id and p.barbearia_id = a.barbearia_id;

create or replace function public.congela_comissao() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'concluido' and (tg_op = 'INSERT' or old.status is distinct from 'concluido') then
    select p.comissao_pct into new.comissao_pct
      from public.profissionais p
     where p.id = new.profissional_id and p.barbearia_id = new.barbearia_id;
  elsif new.status <> 'concluido' then
    new.comissao_pct := null; -- reaberto/cancelado: perde a foto; ao concluir de novo, tira outra
  end if;
  return new;
end $$;

drop trigger if exists ao_mudar_status on public.agendamentos;
create trigger ao_mudar_status
  before insert or update of status on public.agendamentos
  for each row execute function public.congela_comissao();

-- ---------------------------------------------------------------------
-- 3. Repasses (pagamento de comissão)
-- ---------------------------------------------------------------------
-- Chave composta para o repasse nunca apontar para despesa de outra barbearia
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'despesas_barbearia_id_id_key') then
    alter table public.despesas add constraint despesas_barbearia_id_id_key unique (barbearia_id, id);
  end if;
end $$;

create table if not exists public.repasses (
  id              uuid primary key default gen_random_uuid(),
  barbearia_id    uuid not null references public.barbearias (id) on delete cascade,
  profissional_id uuid not null,
  competencia     date not null check (competencia = date_trunc('month', competencia)::date), -- mês do trabalho
  data            date not null default current_date,                                         -- dia do pagamento
  valor           numeric(12,2) not null check (valor > 0),
  forma_pagamento public.forma_pagamento not null,
  observacao      text check (char_length(observacao) <= 200),
  despesa_id      uuid not null unique,
  criado_em       timestamptz not null default now(),
  foreign key (barbearia_id, profissional_id) references public.profissionais (barbearia_id, id),
  -- apagar a despesa (na tela Despesas) apaga o repasse: os dois nunca divergem
  foreign key (barbearia_id, despesa_id) references public.despesas (barbearia_id, id) on delete cascade
);
create index if not exists repasses_barbearia_prof_idx on public.repasses (barbearia_id, profissional_id, competencia);
create index if not exists repasses_profissional_idx on public.repasses (profissional_id);

alter table public.repasses enable row level security;
drop policy if exists "dono_acessa" on public.repasses;
create policy "dono_acessa" on public.repasses for all to authenticated
  using (barbearia_id in (select public.minhas_barbearias()))
  with check (barbearia_id in (select public.minhas_barbearias()));
drop policy if exists "colaborador_le" on public.repasses;
create policy "colaborador_le" on public.repasses for select to authenticated
  using (profissional_id in (select public.meus_profissionais()));

-- Registra o repasse e a despesa "Comissões" numa transação só.
-- SECURITY INVOKER: o RLS do dono vale aqui dentro (colaborador não consegue).
-- Lógica contábil: vencimento = último dia do mês de competência (o saldo PREVISTO
-- reconhece a comissão no mês do trabalho) e pago_em = dia do repasse (caixa).
create or replace function public.registrar_repasse(
  p_barbearia uuid, p_profissional uuid, p_competencia date, p_data date,
  p_valor numeric, p_forma public.forma_pagamento, p_observacao text default null
) returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_comp date := date_trunc('month', p_competencia)::date;
  v_nome text;
  v_cat uuid;
  v_desp uuid;
  v_rep uuid;
begin
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor do repasse deve ser maior que zero.' using errcode = '22023';
  end if;
  select nome into v_nome from public.profissionais where id = p_profissional and barbearia_id = p_barbearia;
  if v_nome is null then
    raise exception 'Profissional não encontrado.' using errcode = '42501';
  end if;

  select id into v_cat from public.categorias_despesa where barbearia_id = p_barbearia and nome = 'Comissões';
  if v_cat is null then
    insert into public.categorias_despesa (barbearia_id, nome) values (p_barbearia, 'Comissões') returning id into v_cat;
  end if;

  insert into public.despesas (barbearia_id, categoria_id, descricao, vencimento, pago_em, valor)
  values (p_barbearia, v_cat, 'Comissão ' || v_nome || ' - ' || to_char(v_comp, 'MM/YYYY'),
          (v_comp + interval '1 month - 1 day')::date, coalesce(p_data, current_date), round(p_valor, 2))
  returning id into v_desp;

  insert into public.repasses (barbearia_id, profissional_id, competencia, data, valor, forma_pagamento, observacao, despesa_id)
  values (p_barbearia, p_profissional, v_comp, coalesce(p_data, current_date), round(p_valor, 2), p_forma,
          nullif(trim(p_observacao), ''), v_desp)
  returning id into v_rep;
  return v_rep;
end $$;

-- ---------------------------------------------------------------------
-- 4. Despesas privadas do colaborador
-- ---------------------------------------------------------------------
create table if not exists public.despesas_colaborador (
  id         uuid primary key default gen_random_uuid(),
  usuario_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       date not null default current_date,
  descricao  text not null check (char_length(trim(descricao)) between 1 and 120),
  categoria  text not null check (char_length(trim(categoria)) between 1 and 40),
  natureza   text not null default 'profissional' check (natureza in ('profissional', 'pessoal')),
  valor      numeric(12,2) not null check (valor > 0),
  criado_em  timestamptz not null default now()
);
create index if not exists despesas_colaborador_usuario_data_idx on public.despesas_colaborador (usuario_id, data);

alter table public.despesas_colaborador enable row level security;
drop policy if exists "so_o_proprio" on public.despesas_colaborador;
create policy "so_o_proprio" on public.despesas_colaborador for all to authenticated
  using (usuario_id = (select auth.uid()))
  with check (usuario_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 5. Leitura do colaborador (somente o necessário)
-- ---------------------------------------------------------------------
create or replace function public.meus_vinculos()
returns table (profissional_id uuid, profissional_nome text, barbearia_id uuid, barbearia_nome text, comissao_pct numeric, ativo boolean)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.nome, b.id, b.nome, p.comissao_pct, p.ativo
    from public.profissionais p
    join public.barbearias b on b.id = p.barbearia_id
   where p.usuario_id = (select auth.uid())
   order by b.nome
$$;

-- Atendimentos do colaborador entre p_de (inclusive) e p_ate (exclusive), no fuso da barbearia.
-- Cliente só pelo primeiro nome; sem telefone e sem observações (LGPD: mínimo necessário).
create or replace function public.meus_atendimentos(p_de date, p_ate date)
returns table (id uuid, profissional_id uuid, inicio timestamptz, servico text, cliente text,
               status public.status_agendamento, valor numeric, comissao_pct numeric)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.profissional_id, a.inicio, s.nome,
         nullif(split_part(trim(c.nome), ' ', 1), ''),
         a.status, a.valor, coalesce(a.comissao_pct, p.comissao_pct)
    from public.agendamentos a
    join public.profissionais p on p.id = a.profissional_id and p.barbearia_id = a.barbearia_id
    join public.barbearias b on b.id = a.barbearia_id
    join public.servicos s on s.id = a.servico_id and s.barbearia_id = a.barbearia_id
    left join public.clientes c on c.id = a.cliente_id and c.barbearia_id = a.barbearia_id
   where p.usuario_id = (select auth.uid())
     and p_ate > p_de and p_ate - p_de <= 400
     and a.status <> 'cancelado'
     and a.inicio >= (p_de::timestamp at time zone coalesce(b.fuso, 'America/Sao_Paulo'))
     and a.inicio <  (p_ate::timestamp at time zone coalesce(b.fuso, 'America/Sao_Paulo'))
   order by a.inicio
$$;

-- Saldo acumulado de comissão (tudo que foi concluído menos tudo que foi repassado).
-- A mesma conta serve para o dono (profissionais das barbearias dele) e para o colaborador (os vínculos dele).
create or replace function public.saldos_comissao()
returns table (profissional_id uuid, barbearia_id uuid, comissao_total numeric, repassado_total numeric, saldo numeric)
language sql stable security definer set search_path = ''
as $$
  with alvo as (
    select p.id, p.barbearia_id, p.comissao_pct
      from public.profissionais p
     where p.barbearia_id in (select public.minhas_barbearias())
        or p.usuario_id = (select auth.uid())
  ), c as (
    select a.profissional_id, round(sum(a.valor * coalesce(a.comissao_pct, alvo.comissao_pct) / 100), 2) as total
      from public.agendamentos a join alvo on alvo.id = a.profissional_id and alvo.barbearia_id = a.barbearia_id
     where a.status = 'concluido'
     group by 1
  ), r as (
    select r.profissional_id, sum(r.valor) as total
      from public.repasses r join alvo on alvo.id = r.profissional_id and alvo.barbearia_id = r.barbearia_id
     group by 1
  )
  select alvo.id, alvo.barbearia_id, coalesce(c.total, 0), coalesce(r.total, 0), coalesce(c.total, 0) - coalesce(r.total, 0)
    from alvo left join c on c.profissional_id = alvo.id left join r on r.profissional_id = alvo.id
$$;

-- ---------------------------------------------------------------------
-- Permissões das funções
-- ---------------------------------------------------------------------
revoke execute on function public.trava_vinculo_colaborador() from public, anon, authenticated;
revoke execute on function public.congela_comissao()          from public, anon, authenticated;
revoke all on function public.vincular_colaborador(uuid, text) from public, anon, authenticated;
grant execute on function public.vincular_colaborador(uuid, text) to service_role;
revoke all on function public.meus_profissionais()                                                    from public, anon;
revoke all on function public.meus_vinculos()                                                         from public, anon;
revoke all on function public.meus_atendimentos(date, date)                                           from public, anon;
revoke all on function public.saldos_comissao()                                                       from public, anon;
revoke all on function public.registrar_repasse(uuid, uuid, date, date, numeric, public.forma_pagamento, text) from public, anon;
grant execute on function public.meus_profissionais()          to authenticated;
grant execute on function public.meus_vinculos()               to authenticated;
grant execute on function public.meus_atendimentos(date, date) to authenticated;
grant execute on function public.saldos_comissao()             to authenticated;
grant execute on function public.registrar_repasse(uuid, uuid, date, date, numeric, public.forma_pagamento, text) to authenticated;

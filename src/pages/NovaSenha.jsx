import { useState } from 'react'
import { Marca } from '../components/Layout.jsx'
import FormNovaSenha from '../components/FormNovaSenha.jsx'

/*
 * Tela aberta pelo link "Redefinir senha" do e-mail. O Supabase ja criou uma sessao temporaria a partir do link;
 * aqui a pessoa escolhe a senha nova. So depois de salvar ela segue para o app.
 */
export default function NovaSenha({ email, onConcluida, onSair }) {
  const [salva, setSalva] = useState(false)

  return (
    <main className="login-form nova-senha">
      <div className="lf">
        <div className="brand-row"><Marca /></div>
        {salva ? (
          <>
            <div>
              <h2>Senha alterada</h2>
              <p className="sub" style={{ marginTop: 8 }}>Pronto. Da próxima vez, entre com o seu e-mail e a nova senha.</p>
            </div>
            <button type="button" className="btn primary block" onClick={onConcluida}>Continuar para o app</button>
          </>
        ) : (
          <>
            <div>
              <h2>Criar nova senha</h2>
              <p className="sub" style={{ marginTop: 8 }}>
                {email ? <>Escolha a nova senha de acesso para <b>{email}</b>.</> : 'Escolha a nova senha de acesso.'}
              </p>
            </div>
            <FormNovaSenha
              classe="lf" classeErro="err"
              onSalva={() => setSalva(true)}
              acaoSecundaria={<button type="button" className="btn ghost" onClick={onSair}>Cancelar e sair</button>}
            />
          </>
        )}
      </div>
    </main>
  )
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { failures, llmApi, type Model, type ModelFields, type Policy } from '../../features/llm/llmApi'
import styles from '../../features/llm/Models.module.scss'

type Providers = { id: Model['provider']; label: string; configured: boolean }[]

const geminiTextRates = new Map([
  ['gemini-3.1-flash-lite', { input: '0.25', output: '1.50' }],
  ['gemini-2.5-flash-lite', { input: '0.10', output: '0.40' }],
])

function ModelEditor({ connection, current, providers, close }: { connection: Connection; current?: Model; providers: Providers; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [initialId] = useState(() => crypto.randomUUID())
  const [fields, setFields] = useState<ModelFields>(() => current ? {
    provider: current.provider, model: current.model, label: current.label, input_price: current.input_price,
    output_price: current.output_price, strength: current.strength, enabled: current.enabled,
  } : { provider: providers.find((provider) => provider.configured)?.id ?? 'openai', model: '', label: '',
    input_price: '0', output_price: '0', strength: 1, enabled: true })
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')
  const [save, saving] = llmApi.useSaveModelMutation()
  const geminiModel = fields.model.trim().replace(/^models\//, '')
  const suggestedRates = fields.provider === 'gemini' ? geminiTextRates.get(geminiModel) : undefined
  const sampleCost = Number(fields.input_price) / 1000 + Number(fields.output_price) / 2000
  const notify = useToast()
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal() }, [])
  function field<K extends keyof ModelFields>(key: K, value: ModelFields[K]) {
    setFields((previous) => ({ ...previous, [key]: value }))
    setError('')
    setWarning('')
  }
  function applyRates(input: string, output: string) {
    setFields((previous) => ({ ...previous, input_price: input, output_price: output }))
    setError('')
    setWarning('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      await save({ connection, values: { ...fields, model: fields.model.trim(), label: fields.label.trim() },
        id: current?.id, version: current?.version, operation_id: initialId, confirm: !!warning }).unwrap()
      notify({ text: current ? 'Model updated.' : 'Model added.' })
      close()
    } catch (error) {
      const detail = message(error, 'Could not save the model.')
      if (detail.includes('Confirm to apply.')) setWarning(detail)
      else { setWarning(''); setError(detail) }
    }
  }
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="model-title" onCancel={(event) => { event.preventDefault(); close() }}>
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <div className={styles.header}><h2 id="model-title">{current ? 'Edit model' : 'Add model'}</h2><button type="button" onClick={close} aria-label="Close model editor">×</button></div>
      <label>Provider<select aria-label="Provider" value={fields.provider} onChange={(event) => field('provider', event.target.value as Model['provider'])}>
        {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
      </select></label>
      <label>Model ID<input required maxLength={150} value={fields.model} onChange={(event) => field('model', event.target.value)} /></label>
      <label>Display name<input required maxLength={100} value={fields.label} onChange={(event) => field('label', event.target.value)} /></label>
      {fields.provider === 'gemini' && <section className={styles.pricing} aria-label="Gemini pricing">
        {suggestedRates ? <>
          <p>Choose the tier for your Google AI project. Paid rates are suggested for standard text chat.</p>
          <div className={styles.actions}>
            <button type="button" onClick={() => applyRates('0', '0')}>Use free tier</button>
            <button type="button" onClick={() => applyRates(suggestedRates.input, suggestedRates.output)}>
              Use paid rates (${suggestedRates.input} in / ${suggestedRates.output} out)
            </button>
          </div>
        </> : <p>{geminiModel ? 'No preset for this model ID. Enter its published rates below.' : 'Enter a model ID to check for a pricing preset.'}</p>}
        <a href="https://aistudio.google.com/docs/pricing" target="_blank" rel="noreferrer">Google Gemini pricing</a>
      </section>}
      <div className={styles.twoFields}>
        <label>Input USD / million<input type="number" min="0" max="100000" step=".000001" required value={fields.input_price} onChange={(event) => field('input_price', event.target.value)} /></label>
        <label>Output USD / million<input type="number" min="0" max="100000" step=".000001" required value={fields.output_price} onChange={(event) => field('output_price', event.target.value)} /></label>
        <label>Capability rating<input type="number" min="1" max="5" required value={fields.strength} onChange={(event) => field('strength', Number(event.target.value))} /></label>
        <label className={styles.check}><input type="checkbox" checked={fields.enabled} onChange={(event) => field('enabled', event.target.checked)} /> Enabled</label>
      </div>
      <p className={styles.muted}>Example estimate for 1,000 input tokens and 500 output tokens: <output>${Number.isFinite(sampleCost) ? sampleCost.toLocaleString('en-US', { maximumFractionDigits: 9 }) : '0'}</output>. Lumi uses the actual token counts reported by the provider for each reply.</p>
      {warning && <p className={styles.warning} role="alert">{warning}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.actions}><button type="button" onClick={close}>Cancel</button>
        <button className={styles.primary} disabled={saving.isLoading}>{warning ? 'Confirm and save' : 'Save model'}</button></div>
    </form>
  </dialog>
}

function PolicyForm({ connection, saved, models }: { connection: Connection; saved: Policy; models: Model[] }) {
  const [policy, setPolicy] = useState(saved)
  const [error, setError] = useState('')
  const [save, saving] = llmApi.useSavePolicyMutation()
  const notify = useToast()
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      await save({ connection, policy }).unwrap()
      notify({ text: 'Retry and fallback policy saved.' })
    } catch (error) { setError(message(error, 'Could not save the policy.')) }
  }
  function move(index: number, by: number) {
    const fallbacks = [...policy.fallbacks]
    ;[fallbacks[index], fallbacks[index + by]] = [fallbacks[index + by], fallbacks[index]]
    setPolicy({ ...policy, fallbacks })
  }
  return <form className={styles.card} onSubmit={(event) => void submit(event)}>
    <h2>Retry and fallback</h2>
    <div className={styles.twoFields}>
      <label>Retries per model<input type="number" min="0" max="3" required value={policy.retries} onChange={(event) => setPolicy({ ...policy, retries: Number(event.target.value) })} /></label>
      <label>Initial retry delay (ms)<input type="number" min="0" max="5000" required value={policy.delay_ms} onChange={(event) => setPolicy({ ...policy, delay_ms: Number(event.target.value) })} /></label>
    </div>
    <div className={styles.twoFields}>{(['retry_on', 'fallback_on'] as const).map((key) =>
      <fieldset key={key}><legend>{key === 'retry_on' ? 'Retry on' : 'Try the next model on'}</legend>
        <div className={styles.checkGroup}>{failures.map((failure) => <label key={failure} className={styles.check}>
          <input type="checkbox" checked={policy[key].includes(failure)} onChange={(event) =>
            setPolicy({ ...policy, [key]: event.target.checked ? [...policy[key], failure] : policy[key].filter((item) => item !== failure) })} />
          {failure.replaceAll('_', ' ')}
        </label>)}</div>
      </fieldset>)}</div>
    <label>Fallback order<select aria-label="Add fallback model" value="" disabled={policy.fallbacks.length >= 5} onChange={(event) => {
      if (event.target.value) setPolicy({ ...policy, fallbacks: [...policy.fallbacks, event.target.value] })
    }}>
      <option value="">Add fallback model</option>
      {models.filter((model) => model.enabled && model.configured && !policy.fallbacks.includes(model.id)).map((model) =>
        <option key={model.id} value={model.id}>{model.label}</option>)}
    </select></label>
    <ol className={styles.fallbacks}>{policy.fallbacks.map((id, index) => <li key={id}>
      <span>{models.find((model) => model.id === id)?.label ?? 'Unavailable model'}</span>
      <button type="button" aria-label="Move fallback up" disabled={!index} onClick={() => move(index, -1)}>↑</button>
      <button type="button" aria-label="Move fallback down" disabled={index === policy.fallbacks.length - 1} onClick={() => move(index, 1)}>↓</button>
      <button type="button" onClick={() => setPolicy({ ...policy, fallbacks: policy.fallbacks.filter((modelId) => modelId !== id) })}>Remove</button>
    </li>)}</ol>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.actions}><button disabled={saving.isLoading} className={styles.primary}>Save policy</button></div>
  </form>
}

export function ModelsPage({ connection }: { connection: Connection }) {
  const query = llmApi.useModelCatalogQuery(connection)
  const [choose, choosing] = llmApi.useChooseModelMutation()
  const [remove, removing] = llmApi.useDeleteModelMutation()
  const [deletion, setDeletion] = useState<Model>()
  const [deleteError, setDeleteError] = useState('')
  const [editor, setEditor] = useState<Model | 'new'>()
  const [selection, setSelection] = useState<{ model: Model; reason: string }>()
  const [error, setError] = useState('')
  const notify = useToast()
  const data = query.data
  async function deleteModel(model: Model) {
    setDeleteError('')
    try {
      await remove({ connection, id: model.id, version: model.version }).unwrap()
      if (selection?.model.id === model.id) setSelection(undefined)
      setDeletion(undefined)
      notify({ text: 'Model deleted.' })
    } catch (error) {
      setDeleteError(message(error, 'Could not delete the model.'))
      void query.refetch()
    }
  }
  async function select(model: Model | null, confirmed = false) {
    setError('')
    try {
      await choose({ connection, model_id: model?.id ?? null, confirm: confirmed }).unwrap()
      setSelection(undefined)
      notify({ text: model ? model.label + ' is the default model.' : 'Local chat is now the default.' })
    } catch (error) {
      const text = message(error, 'Could not switch the default model.')
      if (model && text.includes('Confirm to continue.')) setSelection({ model, reason: text })
      else { setSelection(undefined); setError(text) }
    }
  }
  return <section className={styles.page} aria-labelledby="models-heading">
    <header className={styles.header}><div><h1 id="models-heading">Models</h1><p>Providers, prices and the default used by assistants.</p></div>
      <div className={styles.actions}><Link to="/usage">Usage &amp; cost</Link>
        <button className={styles.primary} disabled={!data} onClick={() => setEditor('new')}>+ Add model</button></div></header>
    {query.isError && <p role="alert" className={styles.error}>{message(query.error, 'Could not load the model catalog.')} <button onClick={() => void query.refetch()}>Retry</button></p>}
    {query.isLoading && <p role="status">Loading models…</p>}
    {data && <>
      <div className={styles.providers}>{data.providers.map((provider) => <div className={styles.card} key={provider.id}>
        <strong>{provider.label}</strong><span data-configured={provider.configured}>{provider.configured ? 'Configured' : 'Setup required'}</span>
      </div>)}</div>
      <section className={styles.surface} aria-label="Registered models">
        {data.models.length === 0 ? <p className={styles.empty}>Add a model ID and its prices to use a configured provider.</p>
          : <div className={styles.scroll} tabIndex={0} aria-label="Models table"><table>
            <thead><tr><th>Provider</th><th>Model</th><th>Input USD / M</th><th>Output USD / M</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>{data.models.map((model) => <tr key={model.id}>
              <td>{data.providers.find((provider) => provider.id === model.provider)?.label}</td>
              <td><strong>{model.label}</strong><small>{model.model}</small></td>
              <td>{model.input_price}</td><td>{model.output_price}</td>
              <td>{data.default_model_id === model.id ? 'Default' : !model.enabled ? 'Disabled' : model.configured ? 'Configured' : 'Setup required'}</td>
              <td><div className={styles.actions}><button onClick={() => setEditor(model)}>Edit</button>
                <button disabled={choosing.isLoading || data.default_model_id === model.id || !model.enabled || !model.configured}
                  onClick={() => void select(model)}>Set default</button>
                <button type="button" className={styles.danger} onClick={() => { setDeleteError(''); setDeletion(model) }}>Delete</button>
              </div></td>
            </tr>)}</tbody>
          </table></div>}
        <div className={styles.tableFooter}><span>{data.default_model_id ? 'A provider model is selected.' : 'Local guidance is the default.'}</span>
          {data.default_model_id && <button disabled={choosing.isLoading} onClick={() => void select(null)}>Use local guidance</button>}
        </div>
      </section>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {selection && <section className={styles.warning} role="alert"><strong>{selection.model.label}</strong><p>{selection.reason}</p>
        <div className={styles.actions}><button onClick={() => setSelection(undefined)}>Keep current default</button>
          <button className={styles.primary} disabled={choosing.isLoading} onClick={() => void select(selection.model, true)}>Confirm switch</button></div>
      </section>}
      <p className={styles.muted}>Enter the provider’s exact model ID and prices in USD per million tokens. Setting an OpenAI-compatible default may send a short test message that counts toward provider usage.</p>
      <PolicyForm key={JSON.stringify(data.policy)} connection={connection} saved={data.policy} models={data.models} />
      {editor && <ModelEditor connection={connection} current={editor === 'new' ? undefined : editor} providers={data.providers} close={() => setEditor(undefined)} />}
      {deletion && <dialog ref={(element) => { if (element && !element.open) element.showModal() }} className={styles.dialog}
        aria-labelledby="delete-model-title" onCancel={(event) => { event.preventDefault(); if (!removing.isLoading) setDeletion(undefined) }}>
        <div className={styles.form}>
          <h2 id="delete-model-title">Delete {deletion.label}?</h2>
          <p>{data.default_model_id === deletion.id ? 'Lumi will switch to local guidance. ' : ''}Recorded usage will remain available.</p>
          {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
          <div className={styles.actions}>
            <button type="button" disabled={removing.isLoading} onClick={() => setDeletion(undefined)}>Keep model</button>
            <button type="button" className={styles.danger} disabled={removing.isLoading}
              onClick={() => void deleteModel(deletion)}>Delete model</button>
          </div>
        </div>
      </dialog>}
    </>}
  </section>
}

import { UploadSimple } from '@phosphor-icons/react'
import { useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import { ApiError, upload } from './api.ts'
import { NAME_MAX, nameOf, NO_DRAFT, problemOf, sizeOf, UPLOAD_TYPES } from './library-model.ts'
import type { Send, UploadDraft } from './library-model.ts'

/** Uploads one picture into the tag that is open. */
export function Upload({
  tag,
  draft,
  edit,
  working,
  uploaded,
  uploading,
  onProgress,
  onUploaded,
  send,
}: {
  tag: number
  draft: UploadDraft
  edit: (change: (draft: UploadDraft) => UploadDraft) => void
  working: boolean
  /** How much of the picture on its way has been sent, or null when none is. */
  uploaded: number | null
  /** A picture is on its way from some tag, which is why nothing else can be sent yet. */
  uploading: boolean
  onProgress: (fraction: number | null) => void
  /** The picture is in; the page decides whether the teacher is still here to be shown it. */
  onUploaded: () => void
  send: Send
}) {
  // What is wrong with the file that was just picked. It is not a draft: the file was not kept.
  const [problem, setProblem] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const { file, preview } = draft
  // Whatever the teacher changes makes it another request.
  const change = (next: Partial<UploadDraft>) =>
    edit((before) => ({ ...before, ...next, key: null }))

  function pick(picked: File | undefined) {
    if (!picked) return
    const wrong = problemOf(picked)
    setProblem(wrong)
    if (wrong) return
    // The address of the picture it replaces is given back here, where it stops being shown.
    // That of a picture that was uploaded is left to the browser, which frees it with the page.
    if (preview) URL.revokeObjectURL(preview)
    const shown = URL.createObjectURL(picked)
    // Another picture is another request, and its name follows it unless the teacher wrote one.
    edit((before) => ({
      ...before,
      file: picked,
      preview: shown,
      name:
        before.name !== (before.file ? nameOf(before.file.name) : '')
          ? before.name
          : nameOf(picked.name),
      key: null,
    }))
  }

  function drop(event: DragEvent) {
    event.preventDefault()
    setOver(false)
    pick(event.dataTransfer.files[0])
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!file) return
    const name = draft.name.trim()
    const key = draft.key ?? crypto.randomUUID()
    edit((before) => ({ ...before, key }))
    const form = new FormData()
    form.set('file', file)
    form.set('tag_id', String(tag))
    form.set('name', name)
    form.set('is_private', String(draft.isPrivate))
    let done = false
    await send('page', async () => {
      onProgress(0)
      try {
        await upload('/api/materials', form, key, onProgress)
      } catch (caught) {
        // The server answered, so this request is over; one that never arrived is sent again as
        // it was. An answer that is not the server's own, as from a proxy that gave up waiting,
        // says nothing about whether the picture arrived, so it counts as none.
        if (caught instanceof ApiError && caught.code !== 'unknown')
          edit((before) => (before.key === key ? { ...before, key: null } : before))
        throw caught
      } finally {
        onProgress(null)
      }
      // What the teacher put in meanwhile is not what was sent, and stays.
      edit((before) => (before.key === key ? NO_DRAFT.upload : before))
      done = true
      return `已上傳「${name}」`
    })
    if (done) onUploaded()
  }

  return (
    <form className="panel" onSubmit={submit}>
      <label
        className="dropzone"
        data-over={over}
        onDragOver={(event) => {
          event.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <UploadSimple weight="fill" aria-hidden />
        <strong>{file ? '更換圖片' : '選擇圖片'}</strong>
        <small>把圖片拖到這裡，或按這裡選檔。PNG、JPEG、WebP，最大 10 MB。</small>
        <input
          type="file"
          accept={UPLOAD_TYPES.join(',')}
          onChange={(event) => {
            pick(event.target.files?.[0])
            // So that picking the same file again, after it was turned down, is noticed.
            event.target.value = ''
          }}
        />
      </label>
      {problem && <p role="alert">{problem}</p>}
      {file && preview && (
        <figure className="chosen">
          <img src={preview} alt="要上傳的圖片" />
          <figcaption>
            {file.name}
            <small>{sizeOf(file.size)}</small>
          </figcaption>
        </figure>
      )}
      <label>
        素材名稱
        <input
          value={draft.name}
          onChange={(event) => change({ name: event.target.value })}
          maxLength={NAME_MAX}
          required
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.isPrivate}
          onChange={(event) => change({ isPrivate: event.target.checked })}
        />
        只有我能用
      </label>
      <button type="submit" disabled={working || !file || draft.name.trim() === ''}>
        上傳到這個種類
      </button>
      {uploaded !== null ? (
        <progress aria-label="上傳進度" value={uploaded} max={1}>
          {Math.round(uploaded * 100)}%
        </progress>
      ) : (
        uploading && <small>圖片上傳中，請稍候</small>
      )}
    </form>
  )
}

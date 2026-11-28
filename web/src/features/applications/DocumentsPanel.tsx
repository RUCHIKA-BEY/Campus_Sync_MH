// Supporting documents for one application: list, open (signed link),
// and, while the application is editable, upload and remove.
import { useRef } from 'react';
import { FileText, Paperclip, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import {
  DOC_MAX_COUNT, DOC_TYPES, openDocument, useAppDocuments, useRemoveDocument, useUploadDocument, type ApplicationKind,
} from '../../lib/applications';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function DocumentsPanel({ kind, id, canEdit }: { kind: ApplicationKind; id: string; canEdit: boolean }) {
  const docs = useAppDocuments(kind, id);
  const upload = useUploadDocument();
  const remove = useRemoveDocument();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const list = docs.data ?? [];

  return (
    <div className="grid gap-2">
      {list.length === 0 && <p className="text-sm text-plum-soft">{canEdit ? 'No documents attached.' : 'No documents were attached.'}</p>}
      {list.map(d => (
        <div key={d.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-cream/60 px-3 py-2 text-sm">
          <FileText className="size-4 shrink-0 text-plum-muted" aria-hidden />
          <button type="button" className="min-w-0 flex-1 truncate text-left font-semibold hover:underline"
                  onClick={() => openDocument(d.storage_path).catch(e => toast(friendlyError(e), 'error'))}>{d.file_name}</button>
          <span className="text-xs text-plum-muted">{kb(d.size_bytes)}</span>
          {canEdit && (
            <Button variant="ghost" size="sm" aria-label={`Remove ${d.file_name}`} disabled={remove.isPending}
                    onClick={() => remove.mutate(d.id, { onError: e => toast(friendlyError(e), 'error') })}>
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {canEdit && list.length < DOC_MAX_COUNT && (
        <>
          <input ref={input} type="file" accept={DOC_TYPES.join(',')} className="sr-only" tabIndex={-1}
                 onChange={e => {
                   const file = e.target.files?.[0];
                   e.target.value = '';
                   if (file) upload.mutate({ kind, id, file }, {
                     onSuccess: () => toast(`${file.name} attached.`, 'success'),
                     onError: err => toast(friendlyError(err), 'error'),
                   });
                 }} />
          <div><Button variant="secondary" size="sm" loading={upload.isPending} loadingLabel="Uploading…" onClick={() => input.current?.click()}>
            <Paperclip className="size-4" />Attach document
          </Button></div>
        </>
      )}
      {canEdit && <p className="text-xs text-plum-muted">PDF, JPG or PNG · up to {DOC_MAX_COUNT} files · 5 MB each · visible only to you and administrators.</p>}
    </div>
  );
}

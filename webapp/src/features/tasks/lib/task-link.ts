/**
 * A task's address: this page's, with the task in the `task` parameter. Every
 * surface that opens the pane reads it from there, so a copied link opens the
 * task wherever it was being viewed — the List, the Board or My Tasks.
 */
export function taskLink(taskId: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('task', taskId);
  return url.toString();
}

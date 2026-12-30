// The public Markdown changelog is the source of truth. Render its headings and
// bullet lists as text, never as HTML.
export function mountChangelog(dialog) {
  const body = dialog.querySelector('.changelog-body');
  let loaded = false;
  let loading = false;

  return async function openChangelog() {
    if (!dialog.open) dialog.showModal();
    if (loaded || loading) return;
    loading = true;
    body.textContent = 'Loading changelog…';

    try {
      const response = await fetch('./CHANGELOG.md');
      if (!response.ok) throw new Error('Unable to load changelog');
      const notes = document.createDocumentFragment();
      let list;
      for (const line of (await response.text()).split(/\r?\n/)) {
        if (line.startsWith('## ') || line.startsWith('### ')) {
          const section = line.startsWith('### ');
          const heading = document.createElement(section ? 'h4' : 'h3');
          heading.textContent = line.slice(section ? 4 : 3);
          notes.append(heading);
          list = null;
        } else if (line.startsWith('- ')) {
          if (!list) {
            list = document.createElement('ul');
            notes.append(list);
          }
          const entry = document.createElement('li');
          entry.textContent = line.slice(2);
          list.append(entry);
        }
      }
      if (!notes.childNodes.length) throw new Error('Missing changelog entries');
      body.replaceChildren(notes);
      loaded = true;
    } catch {
      body.textContent = 'The changelog could not be loaded here. You can view it on GitHub.';
    } finally {
      loading = false;
    }
  };
}

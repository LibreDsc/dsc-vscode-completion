/*
 * Puts the editor in the console of the home page.
 *
 * The editor and the language server behind it are large, so they are loaded
 * only where the console is, and only once the page is there. Without them
 * the console keeps the text it came with.
 *
 * The editor itself is playground/editor.js; scripts/build-playground.js
 * builds it to assets/playground/editor.js.
 */
(function () {
    function mount() {
        var host = document.getElementById('ld-playground');
        if (!host || host.dataset.mounted || typeof Worker === 'undefined') {
            return;
        }
        host.dataset.mounted = 'true';
        // The address in the page is relative to the page; import() would take it relative to this file.
        import(new URL(host.dataset.editor, document.baseURI).href)
            .then(function (editor) {
                editor.mount(host);
            })
            .catch(function (error) {
                delete host.dataset.mounted;
                console.warn('The editor could not be loaded; the console shows its text only.', error);
            });
    }

    // The site swaps pages without loading them, and tells so through document$.
    if (window.document$ && typeof window.document$.subscribe === 'function') {
        window.document$.subscribe(mount);
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount);
    } else {
        mount();
    }
})();

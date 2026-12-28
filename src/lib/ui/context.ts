import { getContext, setContext } from 'svelte';
import type { DocStore } from '$lib/state/doc-store.svelte';
import type { Notices } from '$lib/state/notice.svelte';
import type { StepView } from '$lib/state/step-view.svelte';
import type { VersionStore } from '$lib/state/versions/version-store.svelte';

const KEY = Symbol('edu-editor-store');

export const setStore = (store: DocStore) => setContext(KEY, store);
export const useStore = (): DocStore => getContext(KEY);

const NOTICES = Symbol('edu-editor-notices');

/** Said by the page for itself, and by `Modal` for everything drawn inside it. */
export const setNotices = (notices: Notices) => setContext(NOTICES, notices);
/** Where this component's notices go: the dialog it is drawn in, or the page. */
export const useNotices = (): Notices => getContext(NOTICES);

const STEP_VIEW = Symbol('edu-editor-step-view');

export const setStepView = (view: StepView) => setContext(STEP_VIEW, view);
export const useStepView = (): StepView => getContext(STEP_VIEW);

const VERSIONS = Symbol('edu-editor-versions');

export const setVersions = (versions: VersionStore) => setContext(VERSIONS, versions);
export const useVersions = (): VersionStore => getContext(VERSIONS);

const MENU = Symbol('edu-editor-menu');

/** What a `MenuItem` may ask of the `Menu` it sits in. */
export type MenuContext = { close: () => void };

export const setMenu = (menu: MenuContext) => setContext(MENU, menu);
export const useMenu = (): MenuContext => getContext(MENU);

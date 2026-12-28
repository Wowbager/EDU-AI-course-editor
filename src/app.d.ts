// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
import type { DndEvent } from 'svelte-dnd-action';

declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

/** `svelte-dnd-action`'s events: typed by it only for `use:dndzone`, not for an attachment. */
declare module 'svelte/elements' {
	interface HTMLAttributes<T> {
		onconsider?: (event: CustomEvent<DndEvent<any>>) => void;
		onfinalize?: (event: CustomEvent<DndEvent<any>>) => void;
	}
}

export {};

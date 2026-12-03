// Catalogue list state: pages append, a new search or toggle replaces, and a
// reply from an older (cancelled) request is dropped.
export const initialList = { items: [], total: null, nextCursor: null, req: 0, append: false, loading: false, error: null };

export function listReducer(state, action) {
  switch (action.type) {
    case 'start':
      return { ...state, req: action.req, append: action.append, loading: true, error: null };
    case 'done':
      if (action.req !== state.req) return state;
      return {
        ...state,
        items: state.append ? [...state.items, ...action.data.items] : action.data.items,
        total: state.append ? state.total : action.data.total,
        nextCursor: action.data.nextCursor,
        loading: false,
      };
    case 'fail':
      if (action.req !== state.req) return state;
      return { ...state, loading: false, error: action.error };
    case 'update':
      return { ...state, items: state.items.map((i) => (i.id === action.item.id ? action.item : i)) };
    default:
      return state;
  }
}

/** Published workspace cosmetics. These helpers never grant route or data access. */
export const WORKSPACE_FONTS = ["Space Grotesk", "Inter", "DM Sans", "IBM Plex Sans", "Source Sans 3"];
export const WORKSPACE_SURFACES = ["glass", "solid", "soft"];
export const FIXED_WORKSPACE_MODULES = new Set(["dashboard", "memory", "settings", "developer", "vacation"]);
export const workspaceModuleId = (routeId) => routeId === "leads" ? "crm" : routeId;
export const workspaceNavigationLabel = (item, defaults = {}) => item.customizationLabel ? item.label : defaults[item.id] || item.label;

export function workspaceDisplayName(profile, configuration, tenantId) {
  const name = configuration?.tenantId === tenantId && !configuration.localFallback ? configuration.brand?.organizationName?.trim() : "";
  return name && name !== "My Business" ? name : profile.name;
}

export function composeWorkspaceNavigation(items, configuration, definitions, { tenantId, operator = false, canAccess = () => true } = {}) {
  if (!configuration || configuration.localFallback || configuration.tenantId !== tenantId) return items;
  const registry = new Map(definitions.map((definition, order) => [definition.id, { ...definition, order }]));
  const states = new Map(configuration.modules.map((module) => [module.id, module]));
  const movable = (id) => registry.get(id)?.customerConfigurable && !FIXED_WORKSPACE_MODULES.has(id);
  // Default server order must not replace a business's purposeful route order.
  const configuredOrder = configuration.modules.filter((module) => movable(module.id)).sort((a, b) => a.order - b.order).map((module) => module.id);
  const defaultOrder = configuredOrder.slice().sort((a, b) => registry.get(a).order - registry.get(b).order);
  const reordered = configuredOrder.some((id, index) => id !== defaultOrder[index]);
  const visible = items.filter((item) => operator || !movable(workspaceModuleId(item.id)) || canAccess(workspaceModuleId(item.id)));
  const result = visible.map((item) => {
    const id = workspaceModuleId(item.id), definition = registry.get(id), state = states.get(id);
    if (!movable(id) || !state || state.label === definition.displayName) return item;
    return { ...item, label: state.label, customizationLabel: true };
  });
  if (!reordered) return result;
  // Reorder only editable destinations in their existing slots. Home, business
  // routes and protected operator utilities keep their place and permission flags.
  const ordered = result.filter((item) => movable(workspaceModuleId(item.id))).sort((a, b) => (states.get(workspaceModuleId(a.id))?.order ?? 1001) - (states.get(workspaceModuleId(b.id))?.order ?? 1001));
  let index = 0;
  return result.map((item) => movable(workspaceModuleId(item.id)) ? ordered[index++] : item);
}

export function moveWorkspaceModule(modules, moduleId, direction, definitions) {
  const registry = new Map(definitions.map((definition) => [definition.id, definition]));
  const editable = (id) => registry.get(id)?.customerConfigurable && !FIXED_WORKSPACE_MODULES.has(id);
  const sorted = modules.slice().sort((a, b) => a.order - b.order);
  const indices = sorted.flatMap((module, index) => editable(module.id) ? [index] : []);
  const position = indices.findIndex((index) => sorted[index].id === moduleId), next = position + direction;
  if (position < 0 || ![-1, 1].includes(direction) || next < 0 || next >= indices.length) return modules;
  const left = indices[position], right = indices[next];
  [sorted[left], sorted[right]] = [sorted[right], sorted[left]];
  return sorted.map((module, order) => ({ ...module, order }));
}

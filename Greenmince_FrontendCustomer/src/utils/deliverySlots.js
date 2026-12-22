const slotDefinitions = [
  { id: 'morning', name: 'Morning', timeRange: '7:00 AM – 9:00 AM' },
  { id: 'noon', name: 'Noon', timeRange: '12:00 PM – 2:00 PM' },
  { id: 'evening', name: 'Evening', timeRange: '4:30 PM – 6:30 PM' },
];

const definitionsById = new Map(slotDefinitions.map((definition) => [definition.id, definition]));

export const DELIVERY_SLOT_OPTIONS = Object.freeze(
  slotDefinitions.map((definition) =>
    Object.freeze({ ...definition, label: `${definition.name} (${definition.timeRange} IST)` }),
  ),
);

export function isSupportedDeliverySlot(slotId) {
  return typeof slotId === 'string' && definitionsById.has(slotId);
}

export function getDeliverySlotPresentation(slotId) {
  const definition = definitionsById.get(slotId);
  if (!definition) {
    return {
      id: null,
      name: 'Unknown delivery slot',
      timeRange: null,
      label: 'Unknown delivery slot',
      supported: false,
    };
  }

  return {
    ...definition,
    label: `${definition.name} (${definition.timeRange} IST)`,
    supported: true,
  };
}

export function formatDeliverySlot(slotId) {
  return getDeliverySlotPresentation(slotId).label;
}

function formatIstTime(instant) {
  if (typeof instant !== 'string') return null;
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-IN', {
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  })
    .format(date)
    .toUpperCase();
}

export function formatDeliverySlotWindow(slotId, window) {
  const presentation = getDeliverySlotPresentation(slotId);
  if (!presentation.supported) return presentation.label;

  const startsAt = formatIstTime(window?.startsAt);
  const endsAt = formatIstTime(window?.endsAt);
  if (!startsAt || !endsAt) return presentation.label;
  return `${presentation.name} (${startsAt} – ${endsAt} IST)`;
}

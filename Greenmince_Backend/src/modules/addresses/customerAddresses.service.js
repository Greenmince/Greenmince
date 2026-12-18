import { randomUUID } from 'node:crypto';
import CustomerAddressBook from '../../models/CustomerAddressBook.js';
import { AppError } from '../../utils/AppError.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';

const fail = (message, status, code) => new AppError(message, status, code);
const notFound = () => fail('Address not found.', 404, 'RESOURCE_NOT_FOUND');
const conflict = () =>
  fail('Address book changed; reload and retry.', 409, 'ADDRESS_BOOK_CONFLICT');
const view = (book) => {
  const addresses = book.addresses.map((a) => ({
    addressId: a.addressId,
    type: a.type,
    recipientName: a.recipientName,
    recipientMobile: a.recipientMobile,
    houseBuilding: a.houseBuilding,
    street: a.street || null,
    area: a.area,
    landmark: a.landmark || null,
    city: a.city,
    pinCode: a.pinCode,
    state: a.state,
    country: a.country,
    latitude: a.latitude,
    longitude: a.longitude,
    deliveryInstructions: a.deliveryInstructions || null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    isDefault: a.addressId === book.defaultAddressId,
  }));
  return {
    addresses,
    defaultAddressId: book.defaultAddressId,
    addressCount: addresses.length,
    maximumAddresses: 5,
    version: book.__v,
  };
};
function requireVersion(value, current) {
  if (value === undefined) throw fail('If-Match is required.', 428, 'PRECONDITION_REQUIRED');
  if (!/^\"(?:0|[1-9]\d*)\"$/.test(value))
    throw fail('If-Match is invalid.', 400, 'PRECONDITION_INVALID');
  if (Number(value.slice(1, -1)) !== current) throw conflict();
}

export function createCustomerAddressesService({
  model = CustomerAddressBook,
  transaction = withCatalogTransaction,
} = {}) {
  async function getBook(customerId, session) {
    const query = model.findOne({ customerId });
    if (session) query.session(session);
    return query;
  }
  async function mutate(customerId, etag, operation) {
    return transaction(async (session) => {
      const book = await getBook(customerId, session);
      requireVersion(etag, book?.__v ?? 0);
      if (!book) {
        const created = await operation(null);
        const now = new Date();
        const firstBook = new model({
          customerId,
          addresses: created.addresses.map((address) => ({
            ...address,
            createdAt: now,
            updatedAt: now,
          })),
          defaultAddressId: created.defaultAddressId,
          createdAt: now,
          updatedAt: now,
          __v: 1,
        });
        await firstBook.validate();
        // Mongoose initializes __v to zero for inserts even when supplied.
        // Insert at version one so the first successful mutation cannot be replayed.
        await model.collection.insertOne(firstBook.toObject({ transform: false }), { session });
        return firstBook;
      }
      await operation(book);
      // Every successful conditional mutation, including reselecting the default, advances __v.
      book.updatedAt = new Date();
      await book.save({ session });
      return book;
    }).catch((error) => {
      if (error?.name === 'VersionError' || error?.code === 11000) throw conflict();
      throw error;
    });
  }
  return {
    async list(customerId) {
      const book = await getBook(customerId);
      return book
        ? view(book)
        : {
            addresses: [],
            defaultAddressId: null,
            addressCount: 0,
            maximumAddresses: 5,
            version: 0,
          };
    },
    async get(customerId, addressId) {
      const book = await getBook(customerId);
      const address = book?.addresses.find((a) => a.addressId === addressId);
      if (!address) throw notFound();
      return {
        ...view({ ...book.toObject(), addresses: [address] }).addresses[0],
        version: book.__v,
      };
    },
    async create(customerId, etag, input) {
      const book = await mutate(customerId, etag, async (current) => {
        const addresses = current?.addresses ?? [];
        if (addresses.length >= 5)
          throw fail('Address limit reached.', 409, 'ADDRESS_LIMIT_REACHED');
        const wasEmpty = addresses.length === 0;
        const { makeDefault = false, ...fields } = input;
        const address = { ...fields, addressId: randomUUID(), country: 'India' };
        if (!current) return { addresses: [address], defaultAddressId: address.addressId };
        current.addresses.push(address);
        if (wasEmpty || makeDefault) current.defaultAddressId = address.addressId;
        return current;
      });
      return view(book);
    },
    async patch(customerId, id, etag, input) {
      const book = await mutate(customerId, etag, async (current) => {
        const a = current?.addresses.find((x) => x.addressId === id);
        if (!a) throw notFound();
        Object.assign(a, input);
        return current;
      });
      return view(book);
    },
    async remove(customerId, id, etag) {
      const book = await mutate(customerId, etag, async (current) => {
        const index = current?.addresses.findIndex((a) => a.addressId === id) ?? -1;
        if (index < 0) throw notFound();
        const wasDefault = current.defaultAddressId === id;
        current.addresses.splice(index, 1);
        if (!current.addresses.length) current.defaultAddressId = null;
        else if (wasDefault)
          current.defaultAddressId = [...current.addresses].sort(
            (a, b) => a.createdAt - b.createdAt || a.addressId.localeCompare(b.addressId),
          )[0].addressId;
        return current;
      });
      return view(book);
    },
    async setDefault(customerId, id, etag) {
      const book = await mutate(customerId, etag, async (current) => {
        if (!current?.addresses.some((a) => a.addressId === id)) throw notFound();
        current.defaultAddressId = id;
        return current;
      });
      return view(book);
    },
  };
}

import mongoose from 'mongoose';

const { Schema } = mongoose;
const addressSchema = new Schema(
  {
    addressId: { type: String, required: true, immutable: true },
    type: { type: String, enum: ['home', 'work', 'other'], required: true },
    recipientName: { type: String, required: true, maxlength: 100 },
    recipientMobile: { type: String, required: true, match: /^\+91[6-9]\d{9}$/ },
    houseBuilding: { type: String, required: true, maxlength: 150 },
    street: { type: String, default: '', maxlength: 150 },
    area: { type: String, required: true, maxlength: 100 },
    landmark: { type: String, default: '', maxlength: 150 },
    city: { type: String, required: true, maxlength: 100 },
    pinCode: { type: String, required: true, match: /^[1-9][0-9]{5}$/ },
    state: { type: String, required: true, maxlength: 100 },
    country: { type: String, default: 'India', enum: ['India'] },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    deliveryInstructions: { type: String, default: '', maxlength: 300 },
  },
  { timestamps: true, _id: false, strict: 'throw' },
);

const customerAddressBookSchema = new Schema(
  {
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    addresses: { type: [addressSchema], default: [], validate: (value) => value.length <= 5 },
    defaultAddressId: { type: String, default: null },
    checkoutFence: { type: Number, required: true, default: 0, validate: Number.isSafeInteger },
  },
  {
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
    collection: 'customer_address_books',
  },
);

customerAddressBookSchema.index(
  { customerId: 1 },
  { unique: true, name: 'customer_address_books_customer_unique' },
);
customerAddressBookSchema.pre('validate', function enforceBookInvariants() {
  if (this.addresses.length === 0 && this.defaultAddressId !== null)
    throw new Error('Empty address book cannot have a default.');
  if (
    this.addresses.length > 0 &&
    !this.addresses.some((address) => address.addressId === this.defaultAddressId)
  )
    throw new Error('Address book must have one valid default.');
});

export default mongoose.models.CustomerAddressBook ??
  mongoose.model('CustomerAddressBook', customerAddressBookSchema);

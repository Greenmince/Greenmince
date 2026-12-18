import mongoose from 'mongoose';

const { Schema } = mongoose;
const hubAddressSchema = new Schema(
  {
    houseBuilding: { type: String, required: true, maxlength: 150 },
    street: { type: String, default: '', maxlength: 150 },
    area: { type: String, required: true, maxlength: 100 },
    landmark: { type: String, default: '', maxlength: 150 },
    city: { type: String, required: true, maxlength: 100 },
    pinCode: { type: String, required: true, match: /^[1-9][0-9]{5}$/ },
    state: { type: String, required: true, maxlength: 100 },
    country: { type: String, enum: ['India'], default: 'India' },
  },
  { _id: false, strict: 'throw' },
);
const pricingSlabSchema = new Schema(
  {
    upToDistanceMeters: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000,
      validate: Number.isSafeInteger,
    },
    feePaise: {
      type: Number,
      required: true,
      min: 0,
      max: 10_000_000,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: 'throw' },
);
const deliveryConfigurationSchema = new Schema(
  {
    configurationKey: { type: String, required: true, immutable: true, enum: ['primary'] },
    hubId: {
      type: String,
      required: true,
      immutable: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    hubName: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    hubAddress: { type: hubAddressSchema, required: true },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    deliveryEnabled: { type: Boolean, required: true },
    supportedPinCodes: {
      type: [{ type: String, match: /^[1-9][0-9]{5}$/ }],
      required: true,
      validate: (value) => value.length <= 500 && new Set(value).size === value.length,
    },
    maximumDeliveryDistanceMeters: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000,
      validate: Number.isSafeInteger,
    },
    pricingSlabs: {
      type: [pricingSlabSchema],
      required: true,
      validate: (value) => value.length >= 1 && value.length <= 50,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    checkoutFence: { type: Number, required: true, default: 0, validate: Number.isSafeInteger },
  },
  {
    collection: 'delivery_configurations',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);

deliveryConfigurationSchema.index(
  { configurationKey: 1 },
  { unique: true, name: 'delivery_configuration_singleton_unique' },
);
deliveryConfigurationSchema.index(
  { hubId: 1 },
  { unique: true, name: 'delivery_configuration_hub_unique' },
);
deliveryConfigurationSchema.pre('validate', function validatePolicyCoverage() {
  if (this.deliveryEnabled && this.supportedPinCodes.length === 0)
    throw new Error('Enabled delivery requires supported PIN codes.');
  let boundary = 0;
  for (const slab of this.pricingSlabs) {
    if (
      slab.upToDistanceMeters <= boundary ||
      slab.upToDistanceMeters > this.maximumDeliveryDistanceMeters
    )
      throw new Error(
        'Delivery pricing slabs must be strictly ordered within the maximum distance.',
      );
    boundary = slab.upToDistanceMeters;
  }
  if (boundary !== this.maximumDeliveryDistanceMeters)
    throw new Error('Delivery pricing must end at the maximum distance.');
});

export default mongoose.models.DeliveryConfiguration ??
  mongoose.model('DeliveryConfiguration', deliveryConfigurationSchema);

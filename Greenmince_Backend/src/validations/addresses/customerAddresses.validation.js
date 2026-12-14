import { z } from 'zod';
import { mobileSchema } from '../auth/common.validation.js';

const text = (max) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1).max(max));
const optionalText = (max) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(max))
    .optional();
export const indianStateSchema = z.enum([
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
]);
export const indianPinCodeSchema = z.string().regex(/^[1-9][0-9]{5}$/);
export const latitudeSchema = z.number().finite().min(-90).max(90);
export const longitudeSchema = z.number().finite().min(-180).max(180);

const fields = {
  type: z.enum(['home', 'work', 'other']),
  recipientName: text(100),
  recipientMobile: mobileSchema,
  houseBuilding: text(150),
  street: optionalText(150),
  area: text(100),
  landmark: optionalText(150),
  city: text(100),
  pinCode: indianPinCodeSchema,
  state: indianStateSchema,
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  deliveryInstructions: optionalText(300),
};
export const addressCreateSchema = z
  .object({ ...fields, makeDefault: z.boolean().optional() })
  .strict();
export const addressPatchSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.optional()])))
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required.')
  .refine(
    (value) => (value.latitude === undefined) === (value.longitude === undefined),
    'Latitude and longitude must be updated together.',
  );
export const addressParamsSchema = z.object({ addressId: z.string().uuid() }).strict();

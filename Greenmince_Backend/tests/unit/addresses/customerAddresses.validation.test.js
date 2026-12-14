import { describe, expect, it } from 'vitest';
import {
  addressCreateSchema,
  addressPatchSchema,
} from '../../../src/validations/addresses/customerAddresses.validation.js';

const valid = {
  type: 'home',
  recipientName: 'അനു',
  recipientMobile: '9876543210',
  houseBuilding: 'വീട് 12',
  area: 'പട്ടം',
  city: 'Thiruvananthapuram',
  pinCode: '695004',
  state: 'Kerala',
  latitude: 0,
  longitude: 0,
};
describe('customer address validation', () => {
  it('accepts Unicode and zero coordinates and normalizes the Indian mobile', () => {
    const parsed = addressCreateSchema.parse(valid);
    expect(parsed.recipientMobile).toBe('+919876543210');
    expect(parsed.latitude).toBe(0);
  });
  it('rejects missing address details, invalid PIN and missing map coordinates', () => {
    expect(addressCreateSchema.safeParse({ ...valid, area: '  ' }).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, pinCode: '012345' }).success).toBe(false);
    const { latitude: _latitude, ...missingCoordinates } = valid;
    expect(addressCreateSchema.safeParse(missingCoordinates).success).toBe(false);
  });
  it('requires coordinate pairs and rejects coercion, foreign fields, empty patches and fees', () => {
    expect(addressPatchSchema.safeParse({ latitude: 1 }).success).toBe(false);
    expect(addressPatchSchema.safeParse({ latitude: '1', longitude: 2 }).success).toBe(false);
    expect(addressPatchSchema.safeParse({}).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, deliveryFeePaise: 0 }).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, latitude: Infinity }).success).toBe(false);
  });
  it('enforces state, mobile, and coordinate limits without rejecting valid boundaries', () => {
    expect(addressCreateSchema.safeParse({ ...valid, recipientMobile: '1234567890' }).success).toBe(
      false,
    );
    expect(addressCreateSchema.safeParse({ ...valid, state: 'Atlantis' }).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, latitude: -90, longitude: 180 }).success).toBe(
      true,
    );
    expect(addressCreateSchema.safeParse({ ...valid, latitude: -90.01 }).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, longitude: 180.01 }).success).toBe(false);
    expect(addressCreateSchema.safeParse({ ...valid, isServiceable: true }).success).toBe(false);
  });
});

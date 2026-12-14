import { sendSuccess } from '../../utils/successResponse.js';

export function createDeliveryController({ service }) {
  return {
    async getConfiguration(_request, response) {
      const data = await service.getConfiguration();
      response.set('ETag', `"${data.version}"`);
      return sendSuccess(response, { message: 'Delivery configuration retrieved', data });
    },
    async replaceConfiguration(request, response) {
      const data = await service.replaceConfiguration(
        request.validatedBody,
        request.expectedVersion,
        request,
      );
      response.set('ETag', `"${data.version}"`);
      return sendSuccess(response, {
        statusCode: data.created ? 201 : 200,
        message: data.created ? 'Delivery configuration created' : 'Delivery configuration updated',
        data,
      });
    },
    async preview(request, response) {
      return sendSuccess(response, {
        message: 'Hypothetical delivery policy preview evaluated',
        data: await service.preview(request.validatedBody),
      });
    },
    async estimate(request, response) {
      return sendSuccess(response, {
        message: 'Delivery estimate evaluated',
        data: await service.estimateAddress(
          request.auth.user._id,
          request.validatedParams.addressId,
        ),
      });
    },
  };
}

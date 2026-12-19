import { Test, TestingModule } from '@nestjs/testing';
import { ProductController } from './products.controller';
import { ProductsService } from './products.service';

describe('ProductController', () => {
  let controller: ProductController;
  const mockProductsService = {
    findAllPublic: jest.fn(),
    findAllAdmin: jest.fn(),
    findAllBySeller: jest.fn(),
    findOnePublic: jest.fn(),
    bulkCreate: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ProductController],
      providers: [{ provide: ProductsService, useValue: mockProductsService }],
    }).compile();

    controller = module.get<ProductController>(ProductController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates admin product listing to findAllAdmin', async () => {
    mockProductsService.findAllAdmin.mockResolvedValue({ data: [], total: 0 });
    const res = await controller.getAllAdminProducts({ search: 'dress' } as any);
    expect(mockProductsService.findAllAdmin).toHaveBeenCalledWith({ search: 'dress' });
    expect(res).toEqual({ data: [], total: 0 });
  });
});

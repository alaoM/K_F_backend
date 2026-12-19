import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UserRole } from './user-role.enum';

describe('UsersController', () => {
  let controller: UsersController;
  const mockUsersService = {
    update: jest.fn(),
    restoreUser: jest.fn(),
    findOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: mockUsersService }],
    }).compile();

    controller = module.get<UsersController>(UsersController);
  });

  it('strips privileged fields when non-admin calls PATCH /users/:id on themselves', async () => {
    mockUsersService.update.mockResolvedValue({ id: 'u1', fullName: 'Jane' });

    await controller.update(
      'u1',
      {
        fullName: 'Jane',
        role: UserRole.ADMIN,
        isVerified: true,
        isSuspended: false,
        status: 'active',
      } as any,
      { user: { sub: 'u1', role: UserRole.BUYER } },
    );

    expect(mockUsersService.update).toHaveBeenCalledWith('u1', { fullName: 'Jane' });
  });

  it('rejects non-admin updating another user ID', async () => {
    await expect(
      controller.update(
        'u2',
        { fullName: 'Hacker' } as any,
        { user: { sub: 'u1', role: UserRole.BUYER } },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('preserves role updates for admins', async () => {
    mockUsersService.update.mockResolvedValue({ id: 'u2', role: UserRole.SELLER });

    await controller.update(
      'u2',
      { role: UserRole.SELLER } as any,
      { user: { sub: 'admin-1', role: UserRole.ADMIN } },
    );

    expect(mockUsersService.update).toHaveBeenCalledWith('u2', { role: UserRole.SELLER });
  });

  it('returns accurate restore confirmation message', async () => {
    mockUsersService.restoreUser.mockResolvedValue(undefined);
    const res = await controller.restore('u2', { user: { sub: 'admin-1' } });
    expect(res).toEqual({ message: 'User restored successfully' });
  });
});

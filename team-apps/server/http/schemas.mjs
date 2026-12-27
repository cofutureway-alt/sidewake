/* Request fields that several routes share. */
import { z } from 'zod';

export const password = z.string().min(12).max(128);
export const email = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
export const personName = z.string().trim().min(2).max(60);
export const deviceName = z.string().trim().min(2).max(40);
export const CATEGORIES = ['Productivity', 'People', 'Communication', 'Tools'];

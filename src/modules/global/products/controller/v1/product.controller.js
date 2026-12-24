import { asyncHandler } from "../../../../../shared/utils/asyncHandler/asyncHandler.js";
import * as productService from "../../services/product.service.js";
import {
  createProductSchema,
  updateProductSchema,
  toggleProductStatusSchema,
  listAdminProductsQuerySchema,
} from "../../validation/product.validation.js";

export const listActiveProductsController = asyncHandler(async (_req, res) => {
  const products = await productService.listActiveProducts();
  res.status(200).json({
    success: true,
    data: products,
  });
});

export const listAdminProductsController = asyncHandler(async (req, res) => {
  const parsed = listAdminProductsQuerySchema.parse(req.query);
  const result = await productService.listAdminProducts(parsed);
  res.status(200).json({
    success: true,
    data: result,
  });
});

export const getProductByIdController = asyncHandler(async (req, res) => {
  const product = await productService.getProductById(req.params.id);
  res.status(200).json({
    success: true,
    data: product,
  });
});

export const createProductController = asyncHandler(async (req, res) => {
  const parsed = createProductSchema.parse(req.body);
  const product = await productService.createProduct(parsed);
  res.status(201).json({
    success: true,
    data: product,
  });
});

export const updateProductController = asyncHandler(async (req, res) => {
  const parsed = updateProductSchema.parse(req.body);
  const product = await productService.updateProduct(req.params.id, parsed);
  res.status(200).json({
    success: true,
    data: product,
  });
});

export const toggleProductStatusController = asyncHandler(async (req, res) => {
  const parsed = toggleProductStatusSchema.parse(req.body);
  const product = await productService.setProductStatus(req.params.id, parsed.isActive);
  res.status(200).json({
    success: true,
    data: product,
  });
});

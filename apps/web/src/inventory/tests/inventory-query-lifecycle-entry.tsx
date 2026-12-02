export { act, createElement, StrictMode } from 'react';
export { createRoot } from 'react-dom/client';
export { InventoryPageView } from '../inventory-page.tsx';
export { CandidateSelector } from '../../components/candidate-selector.tsx';
export { ReadContext, ReadScope } from '../../loading/read-scope.ts';
export { LatestQuery } from '../../loading/latest-query.ts';
export { createSyntheticInventoryReader } from '../../../tests/synthetic-reader.ts';
export { createSyntheticProductReader } from '../../../tests/synthetic-product-reader.ts';

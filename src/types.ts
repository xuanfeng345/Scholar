export interface Paper {
  id: string;
  sha: string;
  title: string;
  authors: string;
  year: string;
  collection: string;
  tags: string;
  status: string;
  size: number;
  pages: number;
  created: number;
  updated: number;
  deleted: boolean;
  indexed: boolean;
  external: boolean;
  zotero: boolean;
}
export type Quad = [number, number, number, number];
export interface Note {
  id: string;
  paper_id: string;
  page: number;
  quads: Quad[];
  quote: string;
  body: string;
  color: string;
  revision: number;
  created: number;
  updated: number;
  deleted: boolean;
}
export interface Reading {
  pageNumber: number;
  left: number;
  top: number;
  scale: string;
  rotation: number;
}
export interface Job {
  id: string;
  stage: string;
  done: number;
  total: number | null;
  state: "running" | "succeeded" | "failed" | "canceled";
  error: string | null;
}
export interface Hit {
  paper_id: string;
  page: number;
  source: string;
  excerpt: string;
}

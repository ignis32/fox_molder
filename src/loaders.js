// Parses STL / OBJ / 3MF into plain position (+ index) arrays for the worker.
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';

export async function parseFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  let root;
  if (ext === 'stl') {
    const g = new STLLoader().parse(await file.arrayBuffer());
    root = new THREE.Mesh(g);
  } else if (ext === 'obj') {
    root = new OBJLoader().parse(await file.text());
  } else if (ext === '3mf') {
    root = new ThreeMFLoader().parse(await file.arrayBuffer());
  } else {
    throw new Error('Поддерживаются файлы STL, OBJ и 3MF.');
  }
  root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    meshes.push({
      positions: new Float32Array(g.attributes.position.array),
      indices: g.index ? new Uint32Array(g.index.array) : null,
    });
    g.dispose();
  });
  if (!meshes.length) throw new Error('В файле не найдено ни одной сетки.');
  return meshes;
}

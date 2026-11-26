import 'dart:io';

import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';

enum PhotoSource { camera, library }

/// What the picker gave back: the photo's bytes, nothing (cancelled), or a
/// permission refusal.
sealed class PhotoResult {
  const PhotoResult();
}

class PhotoPicked extends PhotoResult {
  final Uint8List bytes;
  const PhotoPicked(this.bytes);
}

class PhotoCancelled extends PhotoResult {
  const PhotoCancelled();
}

class PhotoDenied extends PhotoResult {
  const PhotoDenied();
}

/// The seam between the scan flow and image_picker. Tests set [instance]
/// to a fake. The photo lives only in memory: the temporary file
/// image_picker writes is deleted right after it is read (C3).
class ReceiptPhotoPicker {
  /// image_picker's pick call; tests pass their own.
  final Future<XFile?> Function(ImageSource source) _pickImage;

  ReceiptPhotoPicker([Future<XFile?> Function(ImageSource source)? pickImage])
      : _pickImage = pickImage ??
            ((source) => ImagePicker().pickImage(
                  source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 80));

  static ReceiptPhotoPicker instance = ReceiptPhotoPicker();

  Future<PhotoResult> pick(PhotoSource source) async {
    final XFile? file;
    try {
      file = await _pickImage(source == PhotoSource.camera ? ImageSource.camera : ImageSource.gallery);
    } on PlatformException catch (e) {
      if (e.code == 'camera_access_denied' || e.code == 'photo_access_denied') return const PhotoDenied();
      rethrow;
    }
    if (file == null) return const PhotoCancelled();
    try {
      return PhotoPicked(await file.readAsBytes());
    } finally {
      try {
        await File(file.path).delete();
      } catch (_) {
        // Best effort: iOS clears its temporary folder too.
      }
    }
  }
}

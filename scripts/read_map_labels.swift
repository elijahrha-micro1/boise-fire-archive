import Foundation
import Vision

struct Label: Encodable {
    let text: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let confidence: Float
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
let image = FileHandle.standardInput.readDataToEndOfFile()
try VNImageRequestHandler(data: image).perform([request])
let labels = (request.results ?? []).compactMap { observation -> Label? in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return Label(text: candidate.string, x: box.midX, y: 1 - box.midY,
                 width: box.width, height: box.height, confidence: candidate.confidence)
}
FileHandle.standardOutput.write(try JSONEncoder().encode(labels))
